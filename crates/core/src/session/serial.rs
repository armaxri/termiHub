//! Serial port session helpers shared between desktop and agent.
//!
//! Provides config parsing (string → `serial2` enums), async port opening,
//! and port listing. The [`Serial`](crate::backends::serial::Serial) backend
//! is the single canonical implementation used by both the desktop and agent.

use crate::util::quote_name::quote_name;
use serial2_tokio::SerialPort;

use crate::config::SerialConfig;
use crate::errors::{ConnectFailureKind, SessionError};
use crate::session::serial_lock::{
    busy_port_owner, is_port_prober, running_port_prober, PortOwner, SerialPortLock,
};
use crate::session::serial_port_info::{hide_macos_duplicate_ports, SerialPortInfo};

/// Pre-parsed serial port configuration.
///
/// Holds `serial2` enum values so they don't need to be re-parsed on every
/// reconnect attempt. Constructed via [`parse_serial_config`].
#[derive(Debug, Clone)]
pub struct ParsedSerialConfig {
    pub port: String,
    pub baud_rate: u32,
    pub char_size: serial2::CharSize,
    pub stop_bits: serial2::StopBits,
    pub parity: serial2::Parity,
    pub flow_control: serial2::FlowControl,
}

/// Parse a [`SerialConfig`] into a [`ParsedSerialConfig`] with validated
/// `serial2` enum values.
///
/// # Mapping rules
///
/// | Field          | Accepted input               | Output                              |
/// |----------------|------------------------------|-------------------------------------|
/// | `data_bits`    | 5, 6, 7, 8                   | `CharSize::{Bits5..Bits8}`          |
/// | `stop_bits`    | 1, 2                         | `StopBits::{One,Two}`               |
/// | `parity`       | "none","odd","even"          | `Parity::{None,Odd,Even}`           |
/// | `flow_control` | "none","hardware","software" | `FlowControl::{None,RtsCts,XonXoff}`|
/// | `baud_rate`    | any non-zero value           | passed through unchanged            |
///
/// # Errors
///
/// Returns [`SessionError::InvalidConfig`] if the port name is empty, the baud
/// rate is `0`, or any of `data_bits` / `stop_bits` / `parity` / `flow_control`
/// is outside the accepted set above. Invalid framing parameters are **rejected,
/// never silently coerced to a default** — this function is the last gate before
/// a real serial port is opened (the desktop `connect()` path does not run the
/// schema validator), and silently opening at the wrong framing (e.g. 8N1 when a
/// corrupt or imported config asked for 7E2) would mis-frame every byte to the
/// attached hardware with no error surfaced. Non-standard baud rates (e.g.
/// `230400`) are accepted, since only `0` is invalid.
pub fn parse_serial_config(config: &SerialConfig) -> Result<ParsedSerialConfig, SessionError> {
    if config.port.is_empty() {
        return Err(SessionError::InvalidConfig(
            "serial port name must not be empty".into(),
        ));
    }

    if config.baud_rate == 0 {
        return Err(SessionError::InvalidConfig(
            "serial baud rate must be greater than 0".into(),
        ));
    }

    let char_size = match config.data_bits {
        5 => serial2::CharSize::Bits5,
        6 => serial2::CharSize::Bits6,
        7 => serial2::CharSize::Bits7,
        8 => serial2::CharSize::Bits8,
        other => {
            return Err(SessionError::InvalidConfig(format!(
                "serial data bits must be 5, 6, 7, or 8, got {other}"
            )));
        }
    };

    let stop_bits = match config.stop_bits {
        1 => serial2::StopBits::One,
        2 => serial2::StopBits::Two,
        other => {
            return Err(SessionError::InvalidConfig(format!(
                "serial stop bits must be 1 or 2, got {other}"
            )));
        }
    };

    let parity = match config.parity.as_str() {
        "none" => serial2::Parity::None,
        "odd" => serial2::Parity::Odd,
        "even" => serial2::Parity::Even,
        other => {
            return Err(SessionError::InvalidConfig(format!(
                "serial parity must be \"none\", \"odd\", or \"even\", got {other:?}"
            )));
        }
    };

    let flow_control = match config.flow_control.as_str() {
        "none" => serial2::FlowControl::None,
        "hardware" => serial2::FlowControl::RtsCts,
        "software" => serial2::FlowControl::XonXoff,
        other => {
            return Err(SessionError::InvalidConfig(format!(
                "serial flow control must be \"none\", \"hardware\", or \"software\", got {other:?}"
            )));
        }
    };

    Ok(ParsedSerialConfig {
        port: config.port.clone(),
        baud_rate: config.baud_rate,
        char_size,
        stop_bits,
        parity,
        flow_control,
    })
}

/// Locale-independent classification of a serial-port open failure.
///
/// Buckets a failed [`SerialPort::open`] into an actionable category so the
/// caller can render a helpful message. Deliberately does **not** carry the
/// message text — the mapping to user-facing strings lives in
/// [`open_serial_port`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SerialOpenError {
    /// The port/device does not exist (unplugged, wrong name).
    NotFound,
    /// The caller lacks permission to open the port.
    PermissionDenied,
    /// The port exists but is held open by another application.
    Busy,
    /// Anything else — surfaced with the raw OS error for diagnosis.
    Other,
}

/// Which numeric space a raw OS error code belongs to.
///
/// The same number means different things per platform (code `5` is `EIO` on
/// Unix but `ERROR_ACCESS_DENIED` on Windows), so the classifier must be told
/// how to read it. Passed explicitly — rather than read via `cfg` inside the
/// classifier — so every platform's CI exercises every platform's mapping.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OsCodeSpace {
    /// `errno` values (Linux, macOS, other Unixes).
    Unix,
    /// `GetLastError` values.
    Windows,
    /// A platform whose code space the classifier does not know; raw codes are
    /// ignored.
    Unknown,
}

/// The code space of the host this binary was compiled for.
const HOST_OS_CODE_SPACE: OsCodeSpace = if cfg!(windows) {
    OsCodeSpace::Windows
} else if cfg!(unix) {
    OsCodeSpace::Unix
} else {
    OsCodeSpace::Unknown
};

/// Classify a serial-port open error **without relying on localized OS text**.
///
/// Thin wrapper over [`classify_open_error_parts`] for the host platform.
fn classify_open_error(err: &std::io::Error) -> SerialOpenError {
    classify_open_error_parts(
        err.kind(),
        err.raw_os_error(),
        &err.to_string(),
        HOST_OS_CODE_SPACE,
    )
}

/// Pure classification of a serial-port open error from its parts.
///
/// The OS error *message* is localized to the display language (on Windows it
/// comes from `FormatMessage`; e.g. "Access is denied" → "Zugriff verweigert"
/// on German Windows), so matching English substrings silently misclassifies on
/// non-English systems. Instead this prefers locale-invariant
/// signals, best first:
///
/// 1. The **raw OS error code** — errno on Unix, `GetLastError` on Windows,
///    read according to `space`. It comes first because std's
///    [`std::io::ErrorKind`] mapping loses the serial-specific meaning: on
///    Windows a COM port held open by another process fails `CreateFile` with
///    `ERROR_ACCESS_DENIED` (5), which std maps to `PermissionDenied`. Standard
///    users have no per-port ACL problem on COM ports, so for a serial open
///    that code means exclusive use in practice and is classified as
///    [`SerialOpenError::Busy`] (#4368).
/// 2. [`std::io::ErrorKind`] — already normalized by the standard library.
/// 3. English-substring matching, kept **only** as a last-resort fallback for
///    the "busy" / "not found" cases when there is neither an OS code nor a
///    classifying kind (`ResourceBusy` is not matched by name so the
///    classifier compiles on every pinned toolchain).
fn classify_open_error_parts(
    kind: std::io::ErrorKind,
    raw_os_error: Option<i32>,
    desc: &str,
    space: OsCodeSpace,
) -> SerialOpenError {
    // 1. Raw OS error code — locale-invariant. "Busy" in particular has no
    //    stable `ErrorKind`, so the code is the only reliable non-text signal.
    if let Some(code) = raw_os_error {
        match space {
            OsCodeSpace::Unix => {
                const ENOENT: i32 = 2; // No such file or directory
                const ENXIO: i32 = 6; // No such device or address
                const EACCES: i32 = 13; // Permission denied
                const EBUSY: i32 = 16; // Device or resource busy
                const ENODEV: i32 = 19; // No such device
                match code {
                    EBUSY => return SerialOpenError::Busy,
                    EACCES => return SerialOpenError::PermissionDenied,
                    ENOENT | ENXIO | ENODEV => return SerialOpenError::NotFound,
                    _ => {}
                }
            }
            OsCodeSpace::Windows => {
                const ERROR_FILE_NOT_FOUND: i32 = 2;
                const ERROR_PATH_NOT_FOUND: i32 = 3;
                const ERROR_ACCESS_DENIED: i32 = 5; // COM port held open by another app
                const ERROR_SHARING_VIOLATION: i32 = 32; // held open by another app
                const ERROR_BUSY: i32 = 170; // the requested resource is in use
                match code {
                    ERROR_ACCESS_DENIED | ERROR_SHARING_VIOLATION | ERROR_BUSY => {
                        return SerialOpenError::Busy
                    }
                    ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => {
                        return SerialOpenError::NotFound
                    }
                    _ => {}
                }
            }
            OsCodeSpace::Unknown => {}
        }
    }

    // 2. Locale-invariant ErrorKind, for errors without a recognized OS code.
    match kind {
        std::io::ErrorKind::NotFound => return SerialOpenError::NotFound,
        std::io::ErrorKind::PermissionDenied => return SerialOpenError::PermissionDenied,
        _ => {}
    }

    // 3. Last-resort English-substring heuristic. Localized on non-English
    //    systems, so it runs only after the locale-invariant checks above fail
    //    to classify the error.
    if desc.contains("busy") || desc.contains("in use") {
        SerialOpenError::Busy
    } else if desc.contains("not found")
        || desc.contains("cannot find")
        || desc.contains("No such file")
    {
        SerialOpenError::NotFound
    } else {
        SerialOpenError::Other
    }
}

/// Baud rates macOS termios can express without the `IOSSIOSPEED` ioctl
/// (`B50`..`B230400` in `<sys/termios.h>`, whose values equal the rate).
///
/// Mirrors the standard-rate set in the vendored `serial2` fork (#3701): these
/// rates are applied with plain `tcsetattr`, so a device that rejects the
/// ioctl still opens at one of them.
#[cfg(target_os = "macos")]
const MACOS_TERMIOS_BAUD_RATES: &[u32] = &[
    50, 75, 110, 134, 150, 200, 300, 600, 1200, 1800, 2400, 4800, 7200, 9600, 14400, 19200, 28800,
    38400, 57600, 76800, 115200, 230400,
];

/// Whether an open error on macOS means the device refused a custom
/// (non-standard) baud rate.
///
/// macOS sets serial speeds with the `IOSSIOSPEED` ioctl, which a
/// pseudo-terminal (a `socat` pair, a serial emulator's `tty.*`) or a driver
/// without custom-speed support rejects with `ENOTTY`/`ENOTSUP`. The vendored
/// `serial2` fork uses the ioctl only for a non-standard rate (plain termios
/// otherwise), so the ioctl error only reaches us for a rate outside
/// [`MACOS_TERMIOS_BAUD_RATES`].
#[cfg(target_os = "macos")]
fn is_custom_baud_rate_rejected(err: &std::io::Error, baud_rate: u32) -> bool {
    matches!(
        err.raw_os_error(),
        Some(libc::ENOTTY) | Some(libc::ENOTSUP) | Some(libc::EOPNOTSUPP)
    ) && !MACOS_TERMIOS_BAUD_RATES.contains(&baud_rate)
}

/// Open a serial port using a pre-parsed configuration.
///
/// The port is switched to **raw mode** before the user's framing is applied:
/// `serial2`'s closure form of `SerialPort::open` starts from the port's
/// *current* settings and only changes what the closure touches, so without
/// [`serial2::Settings::set_raw`] a device left in canonical/echo mode (the
/// default for a fresh pty, and what some drivers start in) would buffer input
/// until a newline, echo it back to the device, translate CR/LF and turn
/// control characters into signals (#3704). On Unix `set_raw` is
/// `cfmakeraw` plus `VMIN = 1` / `VTIME = 0`; on Windows it enables binary mode
/// and disables error-character and NUL stripping.
///
/// On Unix the port is also taken **exclusively** (#7109): an advisory
/// `flock` before the open and `TIOCEXCL` after it, held by the returned
/// [`SerialPortLock`] (see [`crate::session::serial_lock`]). A port another
/// program or another session holds fails as [`ConnectFailureKind::Busy`],
/// naming the holding program where that is cheap to find, or a running port
/// prober such as ModemManager when the holder is hidden (#7440). A root
/// prober can still open the port after us; the caller asks
/// [`check_port_prober_advisory`](crate::session::serial_lock::check_port_prober_advisory)
/// whether ModemManager may (#7497). Keep the
/// lock for as long as the port is open; dropping it releases the port.
///
/// Returns a [`serial2_tokio::SerialPort`] ready for async I/O.
pub fn open_serial_port(
    config: &ParsedSerialConfig,
) -> Result<(SerialPort, SerialPortLock), SessionError> {
    let lock = SerialPortLock::acquire(&config.port).map_err(|e| open_error(config, &e))?;

    let baud_rate = config.baud_rate;
    let char_size = config.char_size;
    let stop_bits = config.stop_bits;
    let parity = config.parity;
    let flow_control = config.flow_control;

    let port = SerialPort::open(&config.port, |mut settings: serial2::Settings| {
        // Raw first: it also resets framing to 8N1 / no flow control, which the
        // user's settings below then override.
        settings.set_raw();
        settings.set_baud_rate(baud_rate)?;
        settings.set_char_size(char_size);
        settings.set_stop_bits(stop_bits);
        settings.set_parity(parity);
        settings.set_flow_control(flow_control);
        Ok(settings)
    })
    .map_err(|e| open_error(config, &e))?;
    lock.make_exclusive();
    Ok((port, lock))
}

/// Map a failed open of `config.port` to the session error the UI shows.
fn open_error(config: &ParsedSerialConfig, e: &std::io::Error) -> SessionError {
    // A device that cannot take a custom speed (a pseudo-terminal, or a
    // driver without IOSSIOSPEED support) only fails here for a non-standard
    // rate — the vendored `serial2` fork sets standard ones with plain termios
    // (#3701). Say so instead of the bare "Inappropriate ioctl" text.
    #[cfg(target_os = "macos")]
    if is_custom_baud_rate_rejected(e, config.baud_rate) {
        return SessionError::SpawnFailed(format!(
            "Serial port {} does not support the non-standard baud rate {} (it may be a \
             pseudo-terminal or a driver without custom-speed support) — choose a standard \
             rate such as 9600 or 115200",
            quote_name(&config.port),
            config.baud_rate
        ));
    }

    // Classify by locale-invariant signals (ErrorKind / raw OS code) rather
    // than the localized OS message text, and carry the result as
    // a typed kind so the UI picks its (localized) remediation hint from the
    // kind rather than from this text. The message therefore
    // states only the fact — no appended remediation clause to split off.
    let port = &config.port;
    match classify_open_error(e) {
        SerialOpenError::NotFound => SessionError::classified(
            ConnectFailureKind::NotFound,
            format!("Serial port {port} not found", port = quote_name(&port)),
        ),
        SerialOpenError::PermissionDenied => SessionError::classified(
            ConnectFailureKind::PermissionDenied,
            format!("Permission denied on {port}", port = quote_name(&port)),
        ),
        SerialOpenError::Busy => {
            let owner = busy_port_owner(port);
            // A root prober's descriptors are hidden from a normal user, so
            // look for a running one only when the owner is not visible or is
            // a prober itself (#7440).
            let prober = match &owner {
                Some(o) if !is_port_prober(&o.name) => None,
                _ => running_port_prober(),
            };
            SessionError::classified(
                ConnectFailureKind::Busy,
                busy_message(port, owner.as_ref(), prober.as_deref()),
            )
        }
        SerialOpenError::Other => SessionError::SpawnFailed(format!(
            "Failed to open serial port {port}: {e}",
            port = quote_name(&port)
        )),
    }
}

/// The message of a busy port: who holds it when known (#7109), or the
/// running port prober (ModemManager, brltty) as the likely holder when the
/// owner is hidden (#7440).
fn busy_message(port: &str, owner: Option<&PortOwner>, prober: Option<&str>) -> String {
    match (owner, prober) {
        (Some(owner), _) if is_port_prober(&owner.name) => format!(
            "Serial port {port} is in use by {owner}, a background service that opens new \
             serial ports",
            port = quote_name(&port)
        ),
        (Some(owner), _) => format!(
            "Serial port {port} is in use by {owner}",
            port = quote_name(&port)
        ),
        (None, Some(prober)) => format!(
            "Serial port {port} is in use by another program (e.g. {prober}, which is running \
             on this host and opens new serial ports)",
            port = quote_name(&port)
        ),
        (None, None) => format!(
            "Serial port {port} is already in use by another application",
            port = quote_name(&port)
        ),
    }
}

/// All built-in Linux `/dev` prefixes scanned to supplement `serial2`'s port enumeration.
///
/// Covers ARM SoC UARTs (PL011/PL010), NVIDIA Tegra/Jetson, NXP i.MX/LP-UART,
/// Xilinx Zynq, Qualcomm MSM/GENI, Amlogic, Samsung Exynos, Renesas, Marvell EBU,
/// STMicro, SiFive RISC-V, USB Gadget Serial, RPMsg co-processor TTYs, Bluetooth
/// RFCOMM, and a range of legacy embedded platforms.
pub const DEFAULT_EXTRA_LINUX_PREFIXES: &[&str] = &[
    // Common ARM / SBC UARTs
    "ttyAMA", // ARM PL011 UART (Raspberry Pi, most ARM SoCs)
    "ttyAM",  // ARM PL010 UART (older ARM boards)
    "ttyS",   // 8250/16550 standard PC UART
    // Generic udev symlinks
    "uart", "serial",
    // NVIDIA Tegra / Jetson
    "ttyTHS", // High-speed UART (Jetson Nano/TX1/TX2/Xavier/Orin)
    "ttyTCU", // Tegra combined UART
    // NXP / Freescale
    "ttymxc", // i.MX6/7/8 UART
    "ttyLP",  // LP-UART (i.MX7, i.MX8, Layerscape)
    // Xilinx / AMD
    "ttyPS", // Zynq / ZynqMP / Kria
    // Qualcomm
    "ttyMSM", // Legacy Snapdragon MSM UART
    "ttyHS",  // Snapdragon 845+ GENI UART
    // Amlogic
    "ttyAML", // S905/S922 (ODROID-C4/N2, VIM3)
    // Samsung
    "ttySAC", // Exynos
    // Renesas
    "ttySC", // SuperH / RZ / R-Car
    // Marvell
    "ttyMV", // EBU (Armada, Turris MOX, ESPRESSObin)
    // Qualcomm Atheros (OpenWrt routers)
    "ttyATH", // AR933x
    // STMicroelectronics
    "ttyAS", // STi SoCs (set-top boxes)
    // NXP automotive
    "ttyLF", // S32 / LinFlex UART
    // Microchip / Atmel
    "ttyAT", // AT91 / SAM series
    // SiFive RISC-V
    "ttySIF", // HiFive Unleashed, U74
    // Virtual / soft serial
    "ttyGS",    // USB Gadget Serial (device side, e.g. RPi Zero acting as USB gadget)
    "ttyRPMSG", // RPMsg TTY — co-processor IPC (STM32MP1, i.MX8, TI AM64x)
    // Bluetooth RFCOMM
    "rfcomm",
    // Legacy / less common platforms
    "ttyPSC", // Freescale MPC52xx / MPC512x (PowerPC)
    "ttyLTQ", // Lantiq XWAY (DSL gateway SoCs)
    "ttyTX",  // NXP LPC32xx
    "ttyAPP", // NXP MXS / i.MX28
    "ttyWMT", // VIA/WonderMedia (old Android tablets)
    "ttyCL",  // Cirrus Logic CLPS711x (ARM7 embedded)
    "ttySA",  // Intel StrongARM SA1100 (iPAQ era)
    "ttyPCH", // Intel Platform Controller Hub EG20T (Atom embedded)
    "ttyNVT", // Nuvoton MA35D1
    "ttyRDA", // RDA Micro 8810
    "ttyOWL", // Actions Semiconductor OWL
    "ttyLXU", // LiteX FPGA soft UART
    "ttyUSI", // Socionext Milbeaut
    "ttySUP", // Sunplus SP7021
    "ttyPIC", // Microchip PIC32 (MIPS)
    "ttyAL",  // Altera/Intel FPGA (NIOS II)
    "ttyHV",  // SPARC/Sun hypervisor serial
    "ttyB",   // HP PA-RISC serial mux
];

/// List available serial port names using all built-in prefixes.
///
/// Returns an empty vector if enumeration fails. On Linux, the result is
/// supplemented with a direct `/dev` scan using [`DEFAULT_EXTRA_LINUX_PREFIXES`]
/// for device patterns that `serial2` may not enumerate (e.g. ARM SoC UARTs).
pub fn list_serial_ports() -> Vec<String> {
    list_serial_ports_with_dev_and_prefixes(
        std::path::Path::new("/dev"),
        DEFAULT_EXTRA_LINUX_PREFIXES,
    )
}

/// List available serial ports using a caller-supplied set of Linux `/dev` prefixes.
///
/// Useful when the caller wants to respect a user-configured prefix list rather
/// than the built-in defaults. On Linux a built-in prefix missing from
/// `enabled_prefixes` also hides the matching ports `serial2` enumerates itself
/// (see `merge_linux_serial_ports`). On non-Linux platforms the
/// `enabled_prefixes` argument is ignored.
pub fn list_serial_ports_with_enabled_prefixes(enabled_prefixes: &[&str]) -> Vec<String> {
    list_serial_ports_with_dev_and_prefixes(std::path::Path::new("/dev"), enabled_prefixes)
}

fn list_serial_ports_with_dev_and_prefixes(
    dev_dir: &std::path::Path,
    extra_prefixes: &[&str],
) -> Vec<String> {
    let crate_ports: Vec<String> = serial2::SerialPort::available_ports()
        .unwrap_or_default()
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    combine_serial_ports(crate_ports, dev_dir, extra_prefixes)
}

/// List the serial ports a user picks from, with the device behind each
/// (#6932), using all built-in prefixes.
///
/// The same enumeration as [`list_serial_ports`], narrowed by
/// [`visible_serial_ports`] (one `cu.*` entry per macOS device, no Bluetooth
/// or debug consoles) and described by
/// [`platform_port_details`](super::serial_reconnect::platform_port_details).
/// It only reads; no port is opened.
pub fn list_serial_port_infos() -> Vec<SerialPortInfo> {
    describe_serial_ports(visible_serial_ports(list_serial_ports()))
}

/// [`list_serial_port_infos`] with a caller-supplied set of Linux `/dev`
/// prefixes (see [`list_serial_ports_with_enabled_prefixes`]).
pub fn list_serial_port_infos_with_enabled_prefixes(
    enabled_prefixes: &[&str],
) -> Vec<SerialPortInfo> {
    describe_serial_ports(visible_serial_ports(
        list_serial_ports_with_enabled_prefixes(enabled_prefixes),
    ))
}

/// The ports worth offering out of an enumeration: on macOS one `cu.*` entry
/// per device, without Bluetooth-Incoming-Port and debug consoles
/// ([`hide_macos_duplicate_ports`]); elsewhere every port. A hidden port still
/// opens when its path is typed.
pub fn visible_serial_ports(ports: Vec<String>) -> Vec<String> {
    if cfg!(target_os = "macos") {
        hide_macos_duplicate_ports(ports)
    } else {
        ports
    }
}

/// Attach the platform's device details to each port, keeping the order.
pub fn describe_serial_ports(ports: Vec<String>) -> Vec<SerialPortInfo> {
    let details = super::serial_reconnect::platform_port_details(&ports);
    ports
        .into_iter()
        .zip(details)
        .map(|(path, d)| port_info(path, d))
        .collect()
}

/// One port's [`SerialPortInfo`] from its platform details.
fn port_info(
    path: String,
    details: super::serial_reconnect::SerialDeviceDetails,
) -> SerialPortInfo {
    let (vendor_id, product_id, serial_number) = match details.identity {
        Some(id) => (Some(id.vendor_id), Some(id.product_id), id.serial_number),
        None => (None, None, None),
    };
    SerialPortInfo {
        path,
        description: details.description,
        manufacturer: details.manufacturer,
        vendor_id,
        product_id,
        serial_number,
    }
}

/// Combine `serial2`'s enumeration (`crate_ports`) with the Linux `dev_dir` scan.
///
/// Split from [`list_serial_ports_with_dev_and_prefixes`] so tests can pass a
/// fixed enumeration instead of the host's real ports: a host with real UARTs
/// (e.g. the `ttyAMA*` ports of an arm64 CI runner) must not leak into them
/// (#5178).
fn combine_serial_ports(
    crate_ports: Vec<String>,
    dev_dir: &std::path::Path,
    extra_prefixes: &[&str],
) -> Vec<String> {
    #[cfg(target_os = "linux")]
    {
        let scanned = scan_extra_linux_serial_ports(dev_dir, extra_prefixes);
        merge_linux_serial_ports(crate_ports, scanned, extra_prefixes)
    }

    #[cfg(not(target_os = "linux"))]
    {
        let _ = (dev_dir, extra_prefixes);
        sort_serial_ports_naturally(crate_ports)
    }
}

/// Sort serial port names in natural order and drop duplicates.
///
/// Embedded numbers compare numerically, so `COM3 < COM9 < COM10 < COM27` and
/// `/dev/ttyUSB2 < /dev/ttyUSB10` — rather than the raw OS enumeration order
/// (Windows' registry order is effectively arbitrary) or a plain lexicographic
/// sort (`COM10 < COM3`). Every port list the desktop and the agent report goes
/// through this, so all consumers see the same order (#5066).
pub fn sort_serial_ports_naturally(mut ports: Vec<String>) -> Vec<String> {
    ports.sort_by(|a, b| alphanumeric_sort::compare_str(a, b).then_with(|| a.cmp(b)));
    ports.dedup();
    ports
}

/// Merge `serial2`'s enumeration with the `/dev` scan hits, deduplicated and sorted.
///
/// The scan prefixes double as a visibility filter: a crate-enumerated port whose
/// device name matches a built-in prefix ([`DEFAULT_EXTRA_LINUX_PREFIXES`]) that the
/// user disabled is dropped, so disabling e.g. `ttyS` hides real `/dev/ttyS*` UARTs
/// that `serial2` lists on its own — not just the ones the scan would have added.
/// A port is kept when any enabled prefix matches it (mirroring the scan, so an
/// enabled `ttySAC` keeps `ttySAC0` even with `ttyS` disabled). Ports matching no
/// built-in prefix at all (e.g. USB adapters `ttyUSB*` / `ttyACM*`) are never
/// filtered, since the settings offer no toggle for them.
#[cfg(target_os = "linux")]
fn merge_linux_serial_ports(
    crate_ports: Vec<String>,
    scanned: Vec<String>,
    enabled_prefixes: &[&str],
) -> Vec<String> {
    let mut ports: Vec<String> = crate_ports
        .into_iter()
        .filter(|port| !hidden_by_disabled_prefix(port, enabled_prefixes))
        .collect();
    for extra in scanned {
        if !ports.contains(&extra) {
            ports.push(extra);
        }
    }
    sort_serial_ports_naturally(ports)
}

/// Whether `port` belongs to a built-in scan prefix that is not enabled.
#[cfg(target_os = "linux")]
fn hidden_by_disabled_prefix(port: &str, enabled_prefixes: &[&str]) -> bool {
    let name = std::path::Path::new(port)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let matches = |prefix: &&str| name.starts_with(*prefix);
    !enabled_prefixes.iter().any(matches) && DEFAULT_EXTRA_LINUX_PREFIXES.iter().any(matches)
}

/// Scan `dev_dir` for Linux UART devices not always enumerated by `serial2`
/// (e.g. PL011 UARTs on Raspberry Pi).
#[cfg(target_os = "linux")]
fn scan_extra_linux_serial_ports(dev_dir: &std::path::Path, prefixes: &[&str]) -> Vec<String> {
    let mut found = Vec::new();
    if let Ok(entries) = std::fs::read_dir(dev_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if prefixes.iter().any(|prefix| name_str.starts_with(prefix)) {
                found.push(entry.path().to_string_lossy().into_owned());
            }
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_config(port: &str) -> SerialConfig {
        SerialConfig {
            port: port.to_string(),
            ..SerialConfig::default()
        }
    }

    /// Assert that parsing `config` fails with [`SessionError::InvalidConfig`].
    ///
    /// Used by the invalid-value rejection tests: for safety-critical serial
    /// hardware an out-of-range framing parameter must be surfaced as an error,
    /// never silently coerced to a default (see the doc comment on
    /// [`parse_serial_config`]).
    fn assert_rejected(config: &SerialConfig) {
        let result = parse_serial_config(config);
        assert!(
            matches!(result, Err(SessionError::InvalidConfig(_))),
            "expected InvalidConfig, got: {result:?}"
        );
    }

    #[test]
    fn busy_message_names_the_owner_when_known() {
        let owner = PortOwner {
            name: "screen".into(),
            pid: 4211,
        };
        assert_eq!(
            busy_message("/dev/ttyUSB0", Some(&owner), None),
            "Serial port “/dev/ttyUSB0” is in use by screen (PID 4211)"
        );
        assert_eq!(
            busy_message("/dev/ttyUSB0", None, None),
            "Serial port “/dev/ttyUSB0” is already in use by another application"
        );
    }

    /// A busy port with no visible owner while a port prober runs names the
    /// prober as the likely cause (#7440): ModemManager runs as root, so a
    /// normal user cannot see which ports it holds.
    #[test]
    fn busy_message_names_a_running_prober_when_the_owner_is_hidden() {
        assert_eq!(
            busy_message("/dev/ttyUSB0", None, Some("ModemManager")),
            "Serial port “/dev/ttyUSB0” is in use by another program \
             (e.g. ModemManager, which is running on this host and opens new serial ports)"
        );
    }

    /// A visible owner that is a port prober says what that program is.
    #[test]
    fn busy_message_explains_a_prober_owner() {
        let owner = PortOwner {
            name: "ModemManager".into(),
            pid: 812,
        };
        assert_eq!(
            busy_message("/dev/ttyUSB0", Some(&owner), Some("ModemManager")),
            "Serial port “/dev/ttyUSB0” is in use by ModemManager (PID 812), \
             a background service that opens new serial ports"
        );
    }

    #[test]
    fn parse_defaults() {
        let cfg = make_config("/dev/ttyUSB0");
        let parsed = parse_serial_config(&cfg).unwrap();
        assert_eq!(parsed.port, "/dev/ttyUSB0");
        assert_eq!(parsed.baud_rate, 115200);
        assert_eq!(parsed.char_size, serial2::CharSize::Bits8);
        assert_eq!(parsed.stop_bits, serial2::StopBits::One);
        assert_eq!(parsed.parity, serial2::Parity::None);
        assert_eq!(parsed.flow_control, serial2::FlowControl::None);
    }

    #[test]
    fn parse_data_bits_five() {
        let cfg = SerialConfig {
            port: "COM1".into(),
            data_bits: 5,
            ..SerialConfig::default()
        };
        let parsed = parse_serial_config(&cfg).unwrap();
        assert_eq!(parsed.char_size, serial2::CharSize::Bits5);
    }

    #[test]
    fn parse_data_bits_six() {
        let cfg = SerialConfig {
            port: "COM1".into(),
            data_bits: 6,
            ..SerialConfig::default()
        };
        let parsed = parse_serial_config(&cfg).unwrap();
        assert_eq!(parsed.char_size, serial2::CharSize::Bits6);
    }

    #[test]
    fn parse_data_bits_seven() {
        let cfg = SerialConfig {
            port: "COM1".into(),
            data_bits: 7,
            ..SerialConfig::default()
        };
        let parsed = parse_serial_config(&cfg).unwrap();
        assert_eq!(parsed.char_size, serial2::CharSize::Bits7);
    }

    #[test]
    fn parse_data_bits_eight() {
        let cfg = SerialConfig {
            port: "COM1".into(),
            data_bits: 8,
            ..SerialConfig::default()
        };
        let parsed = parse_serial_config(&cfg).unwrap();
        assert_eq!(parsed.char_size, serial2::CharSize::Bits8);
    }

    #[test]
    fn parse_data_bits_out_of_range_rejected() {
        for bad in [0u8, 4, 9, 99] {
            assert_rejected(&SerialConfig {
                port: "COM1".into(),
                data_bits: bad,
                ..SerialConfig::default()
            });
        }
    }

    #[test]
    fn parse_stop_bits_one() {
        let cfg = SerialConfig {
            port: "COM1".into(),
            stop_bits: 1,
            ..SerialConfig::default()
        };
        let parsed = parse_serial_config(&cfg).unwrap();
        assert_eq!(parsed.stop_bits, serial2::StopBits::One);
    }

    #[test]
    fn parse_stop_bits_two() {
        let cfg = SerialConfig {
            port: "COM1".into(),
            stop_bits: 2,
            ..SerialConfig::default()
        };
        let parsed = parse_serial_config(&cfg).unwrap();
        assert_eq!(parsed.stop_bits, serial2::StopBits::Two);
    }

    #[test]
    fn parse_stop_bits_out_of_range_rejected() {
        for bad in [0u8, 3, 42] {
            assert_rejected(&SerialConfig {
                port: "COM1".into(),
                stop_bits: bad,
                ..SerialConfig::default()
            });
        }
    }

    #[test]
    fn parse_parity_none() {
        let cfg = SerialConfig {
            port: "COM1".into(),
            parity: "none".into(),
            ..SerialConfig::default()
        };
        let parsed = parse_serial_config(&cfg).unwrap();
        assert_eq!(parsed.parity, serial2::Parity::None);
    }

    #[test]
    fn parse_parity_odd() {
        let cfg = SerialConfig {
            port: "COM1".into(),
            parity: "odd".into(),
            ..SerialConfig::default()
        };
        let parsed = parse_serial_config(&cfg).unwrap();
        assert_eq!(parsed.parity, serial2::Parity::Odd);
    }

    #[test]
    fn parse_parity_even() {
        let cfg = SerialConfig {
            port: "COM1".into(),
            parity: "even".into(),
            ..SerialConfig::default()
        };
        let parsed = parse_serial_config(&cfg).unwrap();
        assert_eq!(parsed.parity, serial2::Parity::Even);
    }

    #[test]
    fn parse_parity_unknown_rejected() {
        for bad in ["mark", "space", "", "None", "ODD"] {
            assert_rejected(&SerialConfig {
                port: "COM1".into(),
                parity: bad.into(),
                ..SerialConfig::default()
            });
        }
    }

    #[test]
    fn parse_flow_control_none() {
        let cfg = SerialConfig {
            port: "COM1".into(),
            flow_control: "none".into(),
            ..SerialConfig::default()
        };
        let parsed = parse_serial_config(&cfg).unwrap();
        assert_eq!(parsed.flow_control, serial2::FlowControl::None);
    }

    #[test]
    fn parse_flow_control_hardware() {
        let cfg = SerialConfig {
            port: "COM1".into(),
            flow_control: "hardware".into(),
            ..SerialConfig::default()
        };
        let parsed = parse_serial_config(&cfg).unwrap();
        assert_eq!(parsed.flow_control, serial2::FlowControl::RtsCts);
    }

    #[test]
    fn parse_flow_control_software() {
        let cfg = SerialConfig {
            port: "COM1".into(),
            flow_control: "software".into(),
            ..SerialConfig::default()
        };
        let parsed = parse_serial_config(&cfg).unwrap();
        assert_eq!(parsed.flow_control, serial2::FlowControl::XonXoff);
    }

    #[test]
    fn parse_flow_control_unknown_rejected() {
        for bad in ["xonxoff", "rtscts", "", "Hardware"] {
            assert_rejected(&SerialConfig {
                port: "COM1".into(),
                flow_control: bad.into(),
                ..SerialConfig::default()
            });
        }
    }

    #[test]
    fn parse_baud_rate_zero_rejected() {
        assert_rejected(&SerialConfig {
            port: "COM1".into(),
            baud_rate: 0,
            ..SerialConfig::default()
        });
    }

    #[test]
    fn parse_non_standard_baud_rate_accepted() {
        // Baud rates beyond the UI dropdown (e.g. 230400, custom) are legitimate
        // on real hardware and must not be rejected — only 0 is invalid.
        for baud in [230400u32, 460800, 921600, 500_000] {
            let cfg = SerialConfig {
                port: "COM1".into(),
                baud_rate: baud,
                ..SerialConfig::default()
            };
            let parsed = parse_serial_config(&cfg).expect("non-standard baud must be accepted");
            assert_eq!(parsed.baud_rate, baud);
        }
    }

    #[test]
    fn parse_empty_port_returns_error() {
        let cfg = SerialConfig::default();
        let result = parse_serial_config(&cfg);
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(
            matches!(err, SessionError::InvalidConfig(_)),
            "expected InvalidConfig, got: {:?}",
            err
        );
    }

    #[test]
    fn parse_custom_baud_rate() {
        let cfg = SerialConfig {
            port: "COM1".into(),
            baud_rate: 9600,
            ..SerialConfig::default()
        };
        let parsed = parse_serial_config(&cfg).unwrap();
        assert_eq!(parsed.baud_rate, 9600);
    }

    #[test]
    fn parse_full_custom_config() {
        let cfg = SerialConfig {
            port: "/dev/ttyS0".into(),
            baud_rate: 9600,
            data_bits: 7,
            stop_bits: 2,
            parity: "even".into(),
            flow_control: "hardware".into(),
        };
        let parsed = parse_serial_config(&cfg).unwrap();
        assert_eq!(parsed.port, "/dev/ttyS0");
        assert_eq!(parsed.baud_rate, 9600);
        assert_eq!(parsed.char_size, serial2::CharSize::Bits7);
        assert_eq!(parsed.stop_bits, serial2::StopBits::Two);
        assert_eq!(parsed.parity, serial2::Parity::Even);
        assert_eq!(parsed.flow_control, serial2::FlowControl::RtsCts);
    }

    // --- sort_serial_ports_naturally tests (#5066) ------------------------

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn natural_sort_orders_windows_com_ports_numerically() {
        // The order the maintainer saw in the dropdown (#5066).
        let raw = names(&[
            "COM7", "COM27", "COM29", "COM28", "COM30", "COM9", "COM10", "COM11", "COM3", "COM31",
        ]);
        assert_eq!(
            sort_serial_ports_naturally(raw),
            names(&[
                "COM3", "COM7", "COM9", "COM10", "COM11", "COM27", "COM28", "COM29", "COM30",
                "COM31",
            ])
        );
    }

    #[test]
    fn natural_sort_orders_linux_device_paths_numerically() {
        let raw = names(&[
            "/dev/ttyUSB10",
            "/dev/ttyS1",
            "/dev/ttyUSB2",
            "/dev/ttyACM0",
            "/dev/ttyS0",
        ]);
        assert_eq!(
            sort_serial_ports_naturally(raw),
            names(&[
                "/dev/ttyACM0",
                "/dev/ttyS0",
                "/dev/ttyS1",
                "/dev/ttyUSB2",
                "/dev/ttyUSB10",
            ])
        );
    }

    #[test]
    fn natural_sort_groups_macos_cu_before_tty() {
        let raw = names(&[
            "/dev/tty.usbserial-110",
            "/dev/cu.usbserial-110",
            "/dev/tty.usbserial-2",
            "/dev/cu.usbserial-2",
            "/dev/cu.Bluetooth-Incoming-Port",
        ]);
        assert_eq!(
            sort_serial_ports_naturally(raw),
            names(&[
                "/dev/cu.Bluetooth-Incoming-Port",
                "/dev/cu.usbserial-2",
                "/dev/cu.usbserial-110",
                "/dev/tty.usbserial-2",
                "/dev/tty.usbserial-110",
            ])
        );
    }

    #[test]
    fn natural_sort_removes_duplicates() {
        let raw = names(&["COM10", "COM2", "COM10", "COM2"]);
        assert_eq!(sort_serial_ports_naturally(raw), names(&["COM2", "COM10"]));
    }

    // --- list_serial_ports tests -----------------------------------------

    #[test]
    fn list_serial_ports_returns_vec() {
        let ports = list_serial_ports();
        assert!(ports.len() < 10_000, "sanity check on port count");
    }

    // --- scan_extra_linux_serial_ports / list_serial_ports_with_dev (Linux) -

    #[cfg(target_os = "linux")]
    mod linux_extra_scan {
        use super::*;
        use std::fs;
        use tempfile::TempDir;

        /// The full listing for a fake `/dev` with a fixed `serial2` enumeration,
        /// so the host's real serial ports never leak into a test (#5178).
        fn list_with(
            dev_dir: &std::path::Path,
            crate_ports: &[String],
            prefixes: &[&str],
        ) -> Vec<String> {
            combine_serial_ports(crate_ports.to_vec(), dev_dir, prefixes)
        }

        fn list_serial_ports_with_dev(dev_dir: &std::path::Path) -> Vec<String> {
            list_with(dev_dir, &[], DEFAULT_EXTRA_LINUX_PREFIXES)
        }

        fn list_serial_ports_with_dev_and_prefixes(
            dev_dir: &std::path::Path,
            prefixes: &[&str],
        ) -> Vec<String> {
            list_with(dev_dir, &[], prefixes)
        }

        fn make_dev_entries(dir: &std::path::Path, names: &[&str]) {
            for name in names {
                fs::write(dir.join(name), b"").unwrap();
            }
        }

        #[test]
        fn scan_finds_ttyama_devices() {
            let dir = TempDir::new().unwrap();
            make_dev_entries(dir.path(), &["ttyAMA1", "ttyAMA2", "tty", "random"]);
            let mut found = scan_extra_linux_serial_ports(dir.path(), DEFAULT_EXTRA_LINUX_PREFIXES);
            found.sort();
            assert!(found.iter().any(|p| p.ends_with("ttyAMA1")));
            assert!(found.iter().any(|p| p.ends_with("ttyAMA2")));
            assert!(!found.iter().any(|p| p.ends_with("/tty")));
        }

        #[test]
        fn scan_finds_ttys_devices() {
            let dir = TempDir::new().unwrap();
            make_dev_entries(dir.path(), &["ttyS0", "ttyS1"]);
            let found = scan_extra_linux_serial_ports(dir.path(), DEFAULT_EXTRA_LINUX_PREFIXES);
            assert!(found.iter().any(|p| p.ends_with("ttyS0")));
            assert!(found.iter().any(|p| p.ends_with("ttyS1")));
        }

        #[test]
        fn scan_finds_uart_devices() {
            let dir = TempDir::new().unwrap();
            make_dev_entries(dir.path(), &["uart0", "uart1"]);
            let found = scan_extra_linux_serial_ports(dir.path(), DEFAULT_EXTRA_LINUX_PREFIXES);
            assert!(found.iter().any(|p| p.ends_with("uart0")));
            assert!(found.iter().any(|p| p.ends_with("uart1")));
        }

        #[test]
        fn scan_finds_serial_devices() {
            let dir = TempDir::new().unwrap();
            make_dev_entries(dir.path(), &["serial0", "serial1"]);
            let found = scan_extra_linux_serial_ports(dir.path(), DEFAULT_EXTRA_LINUX_PREFIXES);
            assert!(found.iter().any(|p| p.ends_with("serial0")));
            assert!(found.iter().any(|p| p.ends_with("serial1")));
        }

        #[test]
        fn scan_does_not_include_unrelated_devices() {
            let dir = TempDir::new().unwrap();
            make_dev_entries(dir.path(), &["ttyUSB0", "ttyACM0", "tty", "null", "zero"]);
            let found = scan_extra_linux_serial_ports(dir.path(), DEFAULT_EXTRA_LINUX_PREFIXES);
            assert!(found.is_empty());
        }

        #[test]
        fn scan_handles_missing_directory_gracefully() {
            let path = std::path::Path::new("/nonexistent/dev/termiHub_test");
            let found = scan_extra_linux_serial_ports(path, DEFAULT_EXTRA_LINUX_PREFIXES);
            assert!(found.is_empty());
        }

        #[test]
        fn list_serial_ports_with_dev_includes_extra_linux_ports() {
            let dir = TempDir::new().unwrap();
            make_dev_entries(dir.path(), &["ttyAMA1", "ttyS0", "uart0", "serial0"]);
            let ports = list_serial_ports_with_dev(dir.path());
            assert!(ports.iter().any(|p| p.ends_with("ttyAMA1")));
            assert!(ports.iter().any(|p| p.ends_with("ttyS0")));
            assert!(ports.iter().any(|p| p.ends_with("uart0")));
            assert!(ports.iter().any(|p| p.ends_with("serial0")));
        }

        #[test]
        fn list_serial_ports_with_dev_deduplicates_ports() {
            // `serial2` and the `/dev` scan both report the same UART: it is
            // listed once. The enumeration is fixed, so a host with a real
            // `/dev/ttyAMA1` (the arm64 CI runner) cannot add a second entry.
            let dir = TempDir::new().unwrap();
            make_dev_entries(dir.path(), &["ttyAMA1"]);
            let path = dir.path().join("ttyAMA1").to_string_lossy().into_owned();
            let ports = list_with(
                dir.path(),
                std::slice::from_ref(&path),
                DEFAULT_EXTRA_LINUX_PREFIXES,
            );
            assert_eq!(ports, vec![path], "ttyAMA1 must not appear twice");
        }

        #[test]
        fn list_serial_ports_with_dev_output_is_sorted() {
            let dir = TempDir::new().unwrap();
            make_dev_entries(
                dir.path(),
                &["ttyS2", "ttyAMA1", "uart0", "serial0", "ttyS0"],
            );
            let ports = list_serial_ports_with_dev(dir.path());
            let sorted = sort_serial_ports_naturally(ports.clone());
            assert_eq!(ports, sorted, "ports should be sorted naturally");
        }

        // --- Former manual items MT-SER-07 / MT-SER-08 (#3683) -------------

        #[test]
        fn custom_prefix_discovers_matching_ports() {
            let dir = TempDir::new().unwrap();
            make_dev_entries(dir.path(), &["ttyTEST0", "ttyS0"]);
            let ports = list_serial_ports_with_dev_and_prefixes(dir.path(), &["ttyTEST"]);
            assert!(ports.iter().any(|p| p.ends_with("/ttyTEST0")), "{ports:?}");
        }

        #[test]
        fn removed_custom_prefix_no_longer_discovers_ports() {
            let dir = TempDir::new().unwrap();
            make_dev_entries(dir.path(), &["ttyTEST0"]);
            let ports = list_serial_ports_with_dev_and_prefixes(dir.path(), &[]);
            assert!(!ports.iter().any(|p| p.ends_with("/ttyTEST0")), "{ports:?}");
        }

        #[test]
        fn disabled_prefix_hides_scanned_ports() {
            let dir = TempDir::new().unwrap();
            make_dev_entries(dir.path(), &["ttyS0", "ttyAMA0"]);
            let ports = list_serial_ports_with_dev_and_prefixes(dir.path(), &["ttyAMA"]);
            assert!(ports.iter().any(|p| p.ends_with("/ttyAMA0")), "{ports:?}");
            assert!(!ports.iter().any(|p| p.ends_with("/ttyS0")), "{ports:?}");
        }

        fn owned(v: &[&str]) -> Vec<String> {
            v.iter().map(|s| (*s).to_string()).collect()
        }

        #[test]
        fn disabled_builtin_prefix_hides_crate_enumerated_ports() {
            // `serial2` enumerates real `/dev/ttyS*` UARTs on its own; a disabled
            // `ttyS` prefix must hide them too, not just the `/dev` scan hits.
            let crate_ports = owned(&["/dev/ttyS0", "/dev/ttyS1", "/dev/ttyAMA0"]);
            let ports = merge_linux_serial_ports(crate_ports, Vec::new(), &["ttyAMA"]);
            assert_eq!(ports, owned(&["/dev/ttyAMA0"]));
        }

        #[test]
        fn crate_ports_without_a_builtin_prefix_are_always_listed() {
            // USB adapters (`ttyUSB`, `ttyACM`) have no toggleable prefix, so the
            // prefix settings must never hide them.
            let crate_ports = owned(&["/dev/ttyUSB0", "/dev/ttyACM0", "/dev/ttyS0"]);
            let ports = merge_linux_serial_ports(crate_ports, Vec::new(), &[]);
            assert_eq!(ports, owned(&["/dev/ttyACM0", "/dev/ttyUSB0"]));
        }

        #[test]
        fn enabled_longer_prefix_keeps_ports_under_a_disabled_shorter_one() {
            // `ttySAC` (enabled) overlaps `ttyS` (disabled): the scan would find
            // `ttySAC0`, so the crate-enumerated copy must be kept as well.
            let crate_ports = owned(&["/dev/ttySAC0", "/dev/ttyS0"]);
            let ports = merge_linux_serial_ports(crate_ports, Vec::new(), &["ttySAC"]);
            assert_eq!(ports, owned(&["/dev/ttySAC0"]));
        }

        #[test]
        fn merge_deduplicates_and_sorts() {
            let crate_ports = owned(&["/dev/ttyUSB0", "/dev/ttyS0"]);
            let scanned = owned(&["/dev/ttyS0", "/dev/ttyAMA0"]);
            let ports = merge_linux_serial_ports(crate_ports, scanned, &["ttyS", "ttyAMA"]);
            assert_eq!(
                ports,
                owned(&["/dev/ttyAMA0", "/dev/ttyS0", "/dev/ttyUSB0"])
            );
        }
    }

    // --- open_serial_port tests ------------------------------------------

    /// A missing port surfaces the typed `NotFound` kind, and the
    /// message states only the fact — the remediation lives in the UI hint.
    #[cfg(unix)]
    #[test]
    fn open_missing_port_is_classified_not_found() {
        let parsed = ParsedSerialConfig {
            port: "/dev/__nonexistent_serial_port__".into(),
            baud_rate: 115200,
            char_size: serial2::CharSize::Bits8,
            stop_bits: serial2::StopBits::One,
            parity: serial2::Parity::None,
            flow_control: serial2::FlowControl::None,
        };
        let err = open_serial_port(&parsed).unwrap_err();
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::NotFound)
        );
        assert!(!err.to_string().contains(" — "), "got: {err}");
    }

    #[test]
    fn open_invalid_port_returns_spawn_failed() {
        let parsed = ParsedSerialConfig {
            port: "/dev/__nonexistent_serial_port__".into(),
            baud_rate: 115200,
            char_size: serial2::CharSize::Bits8,
            stop_bits: serial2::StopBits::One,
            parity: serial2::Parity::None,
            flow_control: serial2::FlowControl::None,
        };
        let result = open_serial_port(&parsed);
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(
            matches!(
                err,
                SessionError::SpawnFailed(_) | SessionError::Classified { .. }
            ),
            "expected SpawnFailed, got: {:?}",
            err
        );
    }

    // --- classify_open_error tests ---------------------------------------
    //
    // The classifier must bucket a failed open by locale-invariant signals
    // (io::ErrorKind + raw OS error code), NOT by the localized OS message text.
    // Errors built via `from_raw_os_error` carry only the numeric
    // code — their `Display` string is the OS's own (localized) strerror — so a
    // correct classification of these proves the mapping does not depend on
    // English text.

    /// Classify a bare raw OS code as it would arrive from `space`.
    ///
    /// Uses `ErrorKind::Other` and a placeholder message so only the code can
    /// drive the result — which proves the mapping does not depend on text.
    /// Callable on every host, so Linux/macOS CI also covers the Windows map.
    fn classify_code(code: i32, space: OsCodeSpace) -> SerialOpenError {
        classify_open_error_parts(std::io::ErrorKind::Other, Some(code), "x", space)
    }

    #[test]
    fn classify_unix_error_codes_by_errno() {
        let unix = OsCodeSpace::Unix;
        // EBUSY (16): no stable ErrorKind — must be caught by the raw code.
        assert_eq!(
            classify_code(16, unix),
            SerialOpenError::Busy,
            "EBUSY should classify as Busy without matching any English text"
        );
        // EACCES (13): permission.
        assert_eq!(classify_code(13, unix), SerialOpenError::PermissionDenied);
        // ENOENT (2) / ENXIO (6) / ENODEV (19): not found.
        assert_eq!(classify_code(2, unix), SerialOpenError::NotFound);
        assert_eq!(classify_code(6, unix), SerialOpenError::NotFound);
        assert_eq!(classify_code(19, unix), SerialOpenError::NotFound);
    }

    #[test]
    fn classify_windows_error_codes_by_code() {
        let win = OsCodeSpace::Windows;
        // ERROR_SHARING_VIOLATION (32): the port is held by another app — the
        // key non-English-text case for "busy" on Windows.
        assert_eq!(
            classify_code(32, win),
            SerialOpenError::Busy,
            "ERROR_SHARING_VIOLATION should classify as Busy on non-English Windows too"
        );
        // ERROR_BUSY (170): resource in use.
        assert_eq!(classify_code(170, win), SerialOpenError::Busy);
        // ERROR_FILE_NOT_FOUND (2) / ERROR_PATH_NOT_FOUND (3): not found.
        assert_eq!(classify_code(2, win), SerialOpenError::NotFound);
        assert_eq!(classify_code(3, win), SerialOpenError::NotFound);
    }

    /// #4368: a COM port held open by another process fails
    /// `CreateFile` with ERROR_ACCESS_DENIED (5), which std maps to
    /// `ErrorKind::PermissionDenied`. The raw code must win over that kind so
    /// the user sees "in use", not "permission denied".
    #[test]
    fn classify_windows_access_denied_as_busy_despite_permission_kind() {
        assert_eq!(
            classify_open_error_parts(
                std::io::ErrorKind::PermissionDenied,
                Some(5),
                "Zugriff verweigert",
                OsCodeSpace::Windows,
            ),
            SerialOpenError::Busy
        );
        // The same number on Unix is EIO, not a permission or busy signal —
        // the kind then decides.
        assert_eq!(
            classify_open_error_parts(
                std::io::ErrorKind::PermissionDenied,
                Some(5),
                "x",
                OsCodeSpace::Unix,
            ),
            SerialOpenError::PermissionDenied
        );
        assert_eq!(classify_code(5, OsCodeSpace::Unix), SerialOpenError::Other);
    }

    /// The wrapper must agree with the pure classifier for the host, so the
    /// real `io::Error` path is covered on whichever platform runs the tests.
    #[test]
    fn classify_open_error_uses_host_code_space() {
        use std::io::Error;
        for code in [2, 3, 5, 6, 13, 16, 19, 32, 170] {
            let err = Error::from_raw_os_error(code);
            assert_eq!(
                classify_open_error(&err),
                classify_open_error_parts(
                    err.kind(),
                    Some(code),
                    &err.to_string(),
                    HOST_OS_CODE_SPACE
                ),
                "code {code}"
            );
        }
        #[cfg(windows)]
        assert_eq!(
            classify_open_error(&Error::from_raw_os_error(5)),
            SerialOpenError::Busy
        );
    }

    #[test]
    fn classify_ignores_raw_codes_from_an_unknown_code_space() {
        assert_eq!(
            classify_code(16, OsCodeSpace::Unknown),
            SerialOpenError::Other
        );
    }

    #[test]
    fn classify_uses_error_kind_when_present() {
        use std::io::{Error, ErrorKind};
        // A synthetic error with no OS code but a locale-invariant kind must
        // still classify correctly (e.g. a message in another language).
        assert_eq!(
            classify_open_error(&Error::new(ErrorKind::NotFound, "Datei nicht gefunden")),
            SerialOpenError::NotFound
        );
        assert_eq!(
            classify_open_error(&Error::new(
                ErrorKind::PermissionDenied,
                "Zugriff verweigert"
            )),
            SerialOpenError::PermissionDenied
        );
    }

    #[test]
    fn classify_falls_back_to_english_substring_for_busy() {
        use std::io::Error;
        // No OS code, no classifying kind — the last-resort English heuristic
        // still catches an in-use message (the fallback path).
        assert_eq!(
            classify_open_error(&Error::other("device or resource busy")),
            SerialOpenError::Busy
        );
        assert_eq!(
            classify_open_error(&Error::other("port already in use")),
            SerialOpenError::Busy
        );
    }

    /// On macOS a device that rejects `IOSSIOSPEED` (a pseudo-terminal) only
    /// surfaces the ioctl error for a non-standard rate; standard rates skip
    /// the ioctl in the vendored `serial2` fork (#3701).
    #[cfg(target_os = "macos")]
    #[test]
    fn custom_baud_rejection_only_for_non_standard_rates() {
        use std::io::Error;
        for code in [libc::ENOTTY, libc::ENOTSUP, libc::EOPNOTSUPP] {
            let err = Error::from_raw_os_error(code);
            assert!(is_custom_baud_rate_rejected(&err, 250_000));
            assert!(is_custom_baud_rate_rejected(&err, 1_000_000));
            assert!(!is_custom_baud_rate_rejected(&err, 9600));
            assert!(!is_custom_baud_rate_rejected(&err, 115_200));
        }
        assert!(!is_custom_baud_rate_rejected(
            &Error::from_raw_os_error(libc::EBUSY),
            250_000
        ));
        assert!(!is_custom_baud_rate_rejected(
            &Error::other("boom"),
            250_000
        ));
    }

    #[test]
    fn classify_unknown_error_is_other() {
        use std::io::Error;
        assert_eq!(
            classify_open_error(&Error::other("something unexpected")),
            SerialOpenError::Other
        );
    }
}

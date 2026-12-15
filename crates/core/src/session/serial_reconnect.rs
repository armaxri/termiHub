//! Serial auto-reconnect: decide which port, if any, to reopen (#5390).
//!
//! When a serial port drops (a USB adapter is unplugged or re-enumerates), the
//! backend reconnect loop retries on the shared policy. Before each attempt it
//! asks [`resolve_reconnect_port`] whether the device the user configured is
//! back. Only a `Reopen` answer opens anything.
//!
//! # Waiting for the device (#7111)
//!
//! A device that is not there is not a failure: someone is holding it, moving
//! it to another bench or reflashing it. Every other answer therefore puts the
//! loop into a **waiting for the device** state that does not count toward the
//! policy's attempt limit, so the tab waits for as long as the user leaves it
//! (its Stop ends the wait). While it waits, the loop checks the port every
//! [`DEVICE_PRESENCE_POLL_MS`] with [`resolve_reconnect_port`] (a cheap check:
//! a path test or the port list, no open) and runs the attempt as soon as the
//! answer is `Reopen`. Only a real open error on a present port counts, backs
//! off and, at the limit, ends on the failure screen.
//!
//! # Identity
//!
//! The configured port path (or COM name) is the persisted identifier. When the
//! platform can read a USB identity for the port ([`SerialDeviceIdentity`]:
//! vendor id, product id and serial number), the loop remembers the identity of
//! the device that was open before the drop and:
//!
//! - reopens the configured name only when the device on it has the **same**
//!   identity — a different adapter plugged into the same name is never opened;
//! - follows a rename (the OS gave the device a new tty / COM name) only when
//!   the remembered identity has a serial number and exactly one present port
//!   carries that full identity. Vendor and product id alone are not unique, so
//!   they never move the session to another name.
//!
//! Without a remembered identity (a non-USB port, or a platform that cannot read
//! it) the loop reopens the configured name once it exists again, and nothing
//! else. It never opens a port the user did not configure.
//!
//! The identity is read from sysfs on Linux, from the IOKit registry on macOS
//! (the USB ancestor of the port's `IOSerialBSDClient`) and from the device
//! tree on Windows (the USB ancestor of the COM port's device node, #5394).
//! Other platforms report none and rely on the configured name alone.

use serde::{Deserialize, Serialize};

/// How often a reconnect loop that waits for its serial device checks whether
/// the port is back, in ms (#7111). Short, so a replug is noticed at once; the
/// check only looks for the port and never opens it.
pub const DEVICE_PRESENCE_POLL_MS: u64 = 1_000;

/// The USB identity of the device behind a serial port.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialDeviceIdentity {
    /// USB vendor id, as four lowercase hex digits (e.g. `0403`).
    pub vendor_id: String,
    /// USB product id, as four lowercase hex digits (e.g. `6001`).
    pub product_id: String,
    /// The USB serial number, when the device reports one.
    pub serial_number: Option<String>,
}

impl SerialDeviceIdentity {
    /// Whether this identity names one physical device: it has a non-empty
    /// serial number. Only such an identity may follow a renamed port.
    pub fn is_unique(&self) -> bool {
        self.serial_number
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
    }

    /// Build an identity from numeric USB ids, in the canonical form the
    /// resolver compares: ids as four lowercase hex digits, an empty serial
    /// number as none. The serial number is case-sensitive and kept as reported.
    pub fn from_usb_ids(vendor_id: u16, product_id: u16, serial_number: Option<&str>) -> Self {
        Self {
            vendor_id: format!("{vendor_id:04x}"),
            product_id: format!("{product_id:04x}"),
            serial_number: serial_number
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
        }
    }

    /// A short human-readable form, e.g. `USB 0403:6001 (serial A10K3Z)`.
    pub fn describe(&self) -> String {
        match self.serial_number.as_deref().filter(|s| !s.is_empty()) {
            Some(serial) => format!(
                "USB {}:{} (serial {serial})",
                self.vendor_id, self.product_id
            ),
            None => format!("USB {}:{}", self.vendor_id, self.product_id),
        }
    }
}

/// What the reconnect loop can see of the machine's serial ports. The
/// production probe is [`SystemSerialPortProbe`]; tests use a fake so no real
/// device is ever touched.
pub trait SerialPortProbe: Send + Sync {
    /// Whether the port `port` currently exists.
    fn port_present(&self, port: &str) -> bool;
    /// Every serial port currently present.
    fn list_ports(&self) -> Vec<String>;
    /// The USB identity of the device behind `port`, if it can be read.
    fn identity(&self, port: &str) -> Option<SerialDeviceIdentity>;
}

/// The answer to "may the reconnect loop open a port now?".
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReconnectPortResolution {
    /// Open this port. It is the configured name, or the name the same device
    /// (matched by its full identity) now carries.
    Reopen {
        /// The port to open.
        port: String,
    },
    /// The configured port is not present. Keep waiting.
    Absent,
    /// The configured port is present, but its device cannot be identified
    /// yet, while the device that was open before the drop could be. Keep
    /// waiting; never open an unverified device.
    Unverified,
    /// A different device is on the configured name. It is not opened.
    DifferentDevice {
        /// The identity of the device now on the configured name.
        found: SerialDeviceIdentity,
    },
}

impl ReconnectPortResolution {
    /// Whether the resolution lets the loop open a port now. Every other
    /// answer means the configured device is not available yet: the loop waits
    /// for it without counting an attempt (#7111).
    pub fn is_reopen(&self) -> bool {
        matches!(self, Self::Reopen { .. })
    }

    /// The reason a non-`Reopen` resolution did not open the port, phrased for
    /// the reconnect overlay. `None` for [`ReconnectPortResolution::Reopen`].
    pub fn waiting_reason(&self, configured: &str) -> Option<String> {
        match self {
            Self::Reopen { .. } => None,
            Self::Absent => Some(format!("Serial port {configured} is not present.")),
            Self::Unverified => Some(format!(
                "Serial port {configured} is back, but its device could not be identified yet."
            )),
            Self::DifferentDevice { found } => Some(format!(
                "A different device ({}) is on {configured}. It was not opened.",
                found.describe()
            )),
        }
    }
}

/// Decide which port the serial reconnect loop may open (see the module docs).
///
/// `configured` is the port the connection names; `remembered` is the identity
/// of the device that was open before the drop, if one was read.
pub fn resolve_reconnect_port(
    configured: &str,
    remembered: Option<&SerialDeviceIdentity>,
    probe: &dyn SerialPortProbe,
) -> ReconnectPortResolution {
    let present = probe.port_present(configured);
    let Some(remembered) = remembered else {
        return if present {
            ReconnectPortResolution::Reopen {
                port: configured.to_string(),
            }
        } else {
            ReconnectPortResolution::Absent
        };
    };

    let on_configured = present.then(|| probe.identity(configured));
    if let Some(Some(found)) = &on_configured {
        if found == remembered {
            return ReconnectPortResolution::Reopen {
                port: configured.to_string(),
            };
        }
    }

    // The configured name is gone or holds another device. Follow the device
    // to a new name only when its identity is unique and exactly one port has it.
    if remembered.is_unique() {
        let mut matches = probe
            .list_ports()
            .into_iter()
            .filter(|p| p != configured)
            .filter(|p| probe.identity(p).as_ref() == Some(remembered));
        if let (Some(port), None) = (matches.next(), matches.next()) {
            return ReconnectPortResolution::Reopen { port };
        }
    }

    match on_configured {
        None => ReconnectPortResolution::Absent,
        Some(None) => ReconnectPortResolution::Unverified,
        Some(Some(found)) => ReconnectPortResolution::DifferentDevice { found },
    }
}

/// The production [`SerialPortProbe`]: the real port list, and the USB identity
/// from sysfs on Linux, IOKit on macOS and the device tree on Windows.
#[derive(Debug, Clone, Copy, Default)]
pub struct SystemSerialPortProbe;

impl SerialPortProbe for SystemSerialPortProbe {
    fn port_present(&self, port: &str) -> bool {
        if cfg!(windows) {
            // COM names are not filesystem paths; ask the port enumeration.
            self.list_ports()
                .iter()
                .any(|p| p.eq_ignore_ascii_case(port))
        } else {
            std::path::Path::new(port).exists()
        }
    }

    fn list_ports(&self) -> Vec<String> {
        super::serial::list_serial_ports()
    }

    fn identity(&self, port: &str) -> Option<SerialDeviceIdentity> {
        platform_usb_identity(port)
    }
}

/// The USB identity of `port` from sysfs: resolve `/dev/serial/by-id/…` links
/// to the tty, then read its USB ancestor.
#[cfg(target_os = "linux")]
fn platform_usb_identity(port: &str) -> Option<SerialDeviceIdentity> {
    let real = std::fs::canonicalize(port).ok()?;
    let tty = real.file_name()?.to_str()?;
    usb_identity_from_sysfs(std::path::Path::new("/sys/class/tty"), tty)
}

/// The USB identity of `port` (`/dev/cu.*` or `/dev/tty.*`) from the IOKit
/// registry.
#[cfg(target_os = "macos")]
fn platform_usb_identity(port: &str) -> Option<SerialDeviceIdentity> {
    macos_usb::usb_identity(port)
}

/// The USB identity of `port` (a COM name) from the Windows device tree.
#[cfg(windows)]
fn platform_usb_identity(port: &str) -> Option<SerialDeviceIdentity> {
    windows_usb::usb_identity(port)
}

/// No USB identity is read on this platform; the loop matches the port name
/// only.
#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
fn platform_usb_identity(_port: &str) -> Option<SerialDeviceIdentity> {
    None
}

#[cfg(target_os = "macos")]
#[path = "serial_usb_identity_macos.rs"]
mod macos_usb;

#[cfg(windows)]
#[path = "serial_usb_identity_windows.rs"]
mod windows_usb;

/// Parse the USB identity out of a Windows device instance id such as
/// `USB\VID_0403&PID_6001\A10K3Z`.
///
/// Returns `None` for an id that is not a whole USB device: another bus
/// (`FTDIBUS\…`, `ACPI\…`), a hub, or one interface of a composite device
/// (`…&MI_00\…`, whose parent is the device). The last segment is the USB
/// serial number unless Windows generated it because the device reports none;
/// a generated instance id contains `&` and yields no serial number.
#[cfg(any(windows, test))]
pub(crate) fn usb_identity_from_windows_device_id(id: &str) -> Option<SerialDeviceIdentity> {
    let mut parts = id.split('\\');
    let (bus, hardware, instance) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() || !bus.eq_ignore_ascii_case("USB") {
        return None;
    }
    let mut vendor_id = None;
    let mut product_id = None;
    for field in hardware.split('&') {
        let (key, value) = field.split_once('_')?;
        let parsed = (value.len() == 4)
            .then(|| u16::from_str_radix(value, 16).ok())
            .flatten();
        match key.to_ascii_uppercase().as_str() {
            "VID" => vendor_id = Some(parsed?),
            "PID" => product_id = Some(parsed?),
            // An interface of a composite device, or a revision / other field
            // this parser does not know: not a whole device.
            _ => return None,
        }
    }
    let serial = (!instance.contains('&')).then_some(instance);
    Some(SerialDeviceIdentity::from_usb_ids(
        vendor_id?,
        product_id?,
        serial,
    ))
}

/// Read the USB identity of tty `tty` from a sysfs `class/tty` directory: walk
/// up from the tty's device to the first ancestor with `idVendor` and
/// `idProduct`, and read its optional `serial`.
#[cfg(target_os = "linux")]
pub(crate) fn usb_identity_from_sysfs(
    class_tty: &std::path::Path,
    tty: &str,
) -> Option<SerialDeviceIdentity> {
    usb_details_from_sysfs(class_tty, tty).and_then(|d| d.identity)
}

/// Read the USB device behind tty `tty` from a sysfs `class/tty` directory:
/// walk up from the tty's device to the first ancestor with `idVendor` and
/// `idProduct`, and read its identity plus its `product` and `manufacturer`
/// strings (#6932). `None` for a tty without a USB ancestor (a built-in UART).
#[cfg(any(target_os = "linux", all(test, unix)))]
pub(crate) fn usb_details_from_sysfs(
    class_tty: &std::path::Path,
    tty: &str,
) -> Option<SerialDeviceDetails> {
    fn read_trimmed(path: &std::path::Path) -> Option<String> {
        let raw = std::fs::read_to_string(path).ok()?;
        let value = raw.trim();
        (!value.is_empty()).then(|| value.to_string())
    }

    let device = std::fs::canonicalize(class_tty.join(tty).join("device")).ok()?;
    let mut dir = Some(device.as_path());
    while let Some(d) = dir {
        if let (Some(vendor_id), Some(product_id)) = (
            read_trimmed(&d.join("idVendor")),
            read_trimmed(&d.join("idProduct")),
        ) {
            // The serial number is case-sensitive; keep it as reported.
            return Some(SerialDeviceDetails {
                description: read_trimmed(&d.join("product")),
                manufacturer: read_trimmed(&d.join("manufacturer")),
                identity: Some(SerialDeviceIdentity {
                    vendor_id: vendor_id.to_ascii_lowercase(),
                    product_id: product_id.to_ascii_lowercase(),
                    serial_number: read_trimmed(&d.join("serial")),
                }),
            });
        }
        dir = d.parent();
    }
    None
}

/// What the OS says about the device behind a serial port (#6932): its name,
/// its maker and its USB identity, each when the platform reports it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SerialDeviceDetails {
    /// The device's name: the USB product string (macOS, Linux) or the device
    /// manager's friendly name (Windows).
    pub description: Option<String>,
    /// The USB manufacturer string.
    pub manufacturer: Option<String>,
    /// The USB identity.
    pub identity: Option<SerialDeviceIdentity>,
}

/// The device details of each of `ports`, in the same order: from sysfs on
/// Linux, the IOKit registry on macOS and the device tree on Windows. It only
/// reads; no port is opened. A port the platform says nothing about gets
/// empty details.
pub fn platform_port_details(ports: &[String]) -> Vec<SerialDeviceDetails> {
    #[cfg(target_os = "linux")]
    {
        ports
            .iter()
            .map(|port| {
                let tty = std::fs::canonicalize(port).ok().and_then(|real| {
                    real.file_name()
                        .and_then(|n| n.to_str())
                        .map(str::to_string)
                });
                tty.and_then(|tty| {
                    usb_details_from_sysfs(std::path::Path::new("/sys/class/tty"), &tty)
                })
                .unwrap_or_default()
            })
            .collect()
    }
    #[cfg(target_os = "macos")]
    {
        macos_usb::port_details(ports)
    }
    #[cfg(windows)]
    {
        ports.iter().map(|p| windows_usb::port_details(p)).collect()
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    {
        vec![SerialDeviceDetails::default(); ports.len()]
    }
}

#[cfg(test)]
#[path = "serial_reconnect_tests.rs"]
mod tests;

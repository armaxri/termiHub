//! A minimal native plugin `cdylib` fixture for the host-loader round-trip test
//! (`core/tests/plugin_host_roundtrip.rs`, #1995).
//!
//! It implements the sound, `#[repr(C)]` opaque-handle ABI from
//! `termihub-plugin-api` (#1990): an echo backend that writes any input it
//! receives straight back to the host's output channel. The four exported
//! symbols mirror the contract documented in `termihub_plugin_api::symbols`.
//!
//! Two knobs let the single fixture drive every test scenario:
//!
//! * `termihub_plugin_abi_version` reads the `TERMIHUB_TEST_PLUGIN_ABI`
//!   environment variable at call time (`"major.minor"`, or a raw packed `u32`
//!   to simulate a pre-freeze plugin), so the test can force an incompatible
//!   value without rebuilding. `TERMIHUB_TEST_PLUGIN_INFO_ABI` likewise
//!   overrides the version reported in `PluginInfo`, to simulate a plugin whose
//!   two version reports disagree.
//! * `termihub_plugin_init` is gated behind the `export-init` feature (on by
//!   default), so a `--no-default-features` build omits it and exercises the
//!   loader's missing-symbol path.
//! * `TERMIHUB_TEST_PLUGIN_RUSTC` / `TERMIHUB_TEST_PLUGIN_PANIC` override the
//!   build toolchain reported in `PluginInfo` (ABI 1.1, PLG-013), to simulate a
//!   plugin built with another compiler or panic strategy.
//! * The `abi-1-0` feature builds a faithful **ABI 1.0** plugin: it reports
//!   ABI 1.0, writes only the frozen 1.0 `PluginInfo` prefix (no toolchain
//!   record) and never reads the 1.1 host context — the shape of a plugin built
//!   before #3576.
//! * The `context` probe (ABI 1.1 builds) reports the host context it received
//!   and logs through it; writing `?cancelled` to such a session reports the
//!   cancellation flag (PLG-014).
//! * The `crash-commands` feature adds input commands that misbehave on
//!   purpose, for the out-of-process isolation tests (#4184): see
//!   [`crash_command`].
//! * The `escape-probe` feature adds `?probe <op> [arg]` commands that try
//!   each operation the OS sandbox must deny, plus positive controls, for the
//!   sandbox tests on every OS (#4186, #4185, #4187): see the `escape` module.
//! * The `tls-probe` feature adds the `tls` session probe (#4818): a
//!   certificate-verified TLS handshake over a bridged connection, its roots
//!   from the host's snapshot only. It needs a public host: nightly lane only.

use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Deserialize;
#[cfg(feature = "export-init")]
use termihub_plugin_api::PluginInfo;
use termihub_plugin_api::{
    AbiVersion, PluginBackend, PluginError, PluginHostBridge, PluginHostServices,
    PluginOutputSender, PluginSessionConfig, PluginStatus, PluginTerminalBackend, PluginWriteMode,
};

/// The ABI this build reports: a faithful 1.0 plugin under `abi-1-0`, else the
/// SDK's current ABI.
#[cfg(feature = "abi-1-0")]
const FIXTURE_ABI: AbiVersion = AbiVersion::new(1, 0);
#[cfg(not(feature = "abi-1-0"))]
const FIXTURE_ABI: AbiVersion = termihub_plugin_api::CURRENT_PLUGIN_ABI_VERSION;

// The packaging-time copy of `FIXTURE_ABI` the packer reads without loading the
// library (#3372). The entry point below is hand-written (it honours a test
// override), so it embeds just the marker rather than using
// `export_plugin_abi_version!`.
termihub_plugin_api::embed_plugin_abi_marker!(FIXTURE_ABI);

/// A backend that echoes written input straight back to the host output sink.
struct EchoBackend {
    output: PluginOutputSender,
    alive: AtomicBool,
    /// The ABI 1.1 host services, kept for the `?cancelled` query.
    services: Option<PluginHostServices>,
    /// Block inside `close` for this many milliseconds (#4499).
    stall_close_ms: u64,
}

impl PluginTerminalBackend for EchoBackend {
    fn write_input(&self, data: &[u8]) -> Result<(), PluginError> {
        #[cfg(feature = "crash-commands")]
        if let Some(mib) = data.strip_prefix(b"!flood:") {
            return flood(&self.output, mib);
        }
        #[cfg(feature = "crash-commands")]
        if let Some(reply) = crash_command(data) {
            return self.output.send(reply.as_bytes());
        }
        #[cfg(feature = "escape-probe")]
        if let Some(reply) = escape::probe_command(data) {
            return self.output.send(reply.as_bytes());
        }
        if data == b"?cancelled" {
            let reply = match &self.services {
                Some(services) => format!("CANCELLED:{}", services.is_cancelled()),
                None => "CANCELLED:none".to_owned(),
            };
            return self.output.send(reply.as_bytes());
        }
        self.output.send(data)
    }

    fn resize(&self, _cols: u16, _rows: u16) -> Result<(), PluginError> {
        Ok(())
    }

    fn close(&self) -> Result<(), PluginError> {
        if self.stall_close_ms > 0 {
            // A slow close: the runner's Close reply waits on it.
            std::thread::sleep(std::time::Duration::from_millis(self.stall_close_ms));
        }
        self.alive.store(false, Ordering::SeqCst);
        Ok(())
    }

    fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }
}

/// `!flood:<MiB>` — send `<MiB>` MiB of output in 64 KiB chunks as fast as
/// the channel takes them (the output rate cap, #4203), then `FLOODED`. Stops
/// early once the host is gone.
#[cfg(feature = "crash-commands")]
fn flood(output: &PluginOutputSender, mib: &[u8]) -> Result<(), PluginError> {
    let mib: usize = std::str::from_utf8(mib)
        .ok()
        .and_then(|n| n.parse().ok())
        .unwrap_or(0);
    let chunk = vec![b'#'; 64 * 1024];
    for _ in 0..mib * 16 {
        output.send(&chunk)?;
    }
    output.send(b"FLOODED")
}

/// MiB held by the `!hoard` fixture so far.
#[cfg(feature = "crash-commands")]
static HOARDED_MIB: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Misbehave on purpose (#4184 isolation fixtures). Returns the reply line for
/// the commands that return, `None` for ordinary input.
///
/// * `!segv` — write through a null pointer (SIGSEGV).
/// * `!abort` — `std::process::abort()` (SIGABRT, like `panic = "abort"`).
/// * `!spin` — spin forever on the runner's request thread (a hang).
/// * `!alloc` — allocate and touch memory without bound, 4 MiB per ms at
///   most.
/// * `!hoard:<MiB>` — allocate and keep `<MiB>` MiB of incompressible memory
///   on a background thread (so pings keep flowing): `HOARDING`.
/// * `!hoarded` — how many MiB the hoard holds so far: `HOARDED:<MiB>`.
/// * `!garbage` — write a frame of an unknown kind straight onto the runner's
///   IPC channel, as a hostile plugin could: descriptor 3 on Unix, the
///   inherited pipe handle named by `--ipc-handle` on Windows.
/// * `!fds` — open `/dev/null` until it fails: `FDS:<count>` (Unix; Windows
///   has no per-process handle cap to probe).
/// * `!spawn` — try to start a shell (`/bin/sh`; `cmd.exe` from the system
///   directory on Windows): `SPAWN_OK`, `SPAWN_DENIED`, or `SPAWN_MISSING`
///   when the shell does not exist (so a missing binary never passes for a
///   denial).
/// * `!fdstat:<n>` — what descriptor `<n>` is in the runner (#4203, Unix):
///   `FDSTAT:CLOSED`, `FDSTAT:<dev>:<ino>`, or `FDSTAT:ERR:<error>`.
///
/// `!flood:<MiB>` is handled by the backend itself (it needs the output).
///
/// On Windows `!segv` is an access violation (`0xC0000005`) and `!abort` a
/// fail-fast (`0xC0000409`): the exception codes the runner exits with.
#[cfg(feature = "crash-commands")]
fn crash_command(data: &[u8]) -> Option<String> {
    match data {
        b"!segv" => {
            // SAFETY: deliberately not — this is the segfault fixture.
            unsafe { std::ptr::null_mut::<u8>().write_volatile(1) };
            None
        }
        b"!abort" => std::process::abort(),
        b"!spin" => loop {
            std::hint::spin_loop();
        },
        b"!alloc" => {
            let mut hoard: Vec<Vec<u8>> = Vec::new();
            loop {
                // Touch every page so the memory is resident, not just mapped.
                hoard.push(vec![0x5a; 4 * 1024 * 1024]);
                std::thread::sleep(std::time::Duration::from_millis(1));
            }
        }
        _ if data.starts_with(b"!hoard:") => {
            let mib: usize = std::str::from_utf8(&data[b"!hoard:".len()..])
                .ok()
                .and_then(|n| n.parse().ok())
                .unwrap_or(0);
            std::thread::spawn(move || {
                let mut state = 0x9e37_79b9_7f4a_7c15_u64;
                for _ in 0..mib {
                    // Pseudo-random words: the OS cannot compress or dedupe
                    // the pages away, so they stay resident.
                    let chunk: Vec<u64> = (0..128 * 1024)
                        .map(|_| {
                            state ^= state << 13;
                            state ^= state >> 7;
                            state ^= state << 17;
                            state
                        })
                        .collect();
                    std::mem::forget(chunk);
                    HOARDED_MIB.fetch_add(1, Ordering::SeqCst);
                }
            });
            Some("HOARDING".to_owned())
        }
        b"!hoarded" => Some(format!("HOARDED:{}", HOARDED_MIB.load(Ordering::SeqCst))),
        #[cfg(unix)]
        b"!garbage" => {
            use std::os::fd::FromRawFd;
            // Length 1, kind 0xEE (unknown): the host must kill the runner.
            // SAFETY: fd 3 is the runner's IPC channel; ManuallyDrop keeps it
            // open for the runner.
            let mut channel = std::mem::ManuallyDrop::new(unsafe { std::fs::File::from_raw_fd(3) });
            let _ = channel.write_all(&[0, 0, 0, 1, 0xEE]);
            Some("GARBAGE_SENT".to_owned())
        }
        #[cfg(windows)]
        b"!garbage" => Some(win::write_garbage_frame()),
        #[cfg(unix)]
        b"!fds" => {
            let mut held = Vec::new();
            while let Ok(file) = std::fs::File::open("/dev/null") {
                held.push(file);
                if held.len() > 100_000 {
                    break;
                }
            }
            Some(format!("FDS:{}", held.len()))
        }
        #[cfg(unix)]
        _ if data.starts_with(b"!fdstat:") => {
            use std::os::fd::FromRawFd;
            use std::os::unix::fs::MetadataExt;
            let Some(fd) = std::str::from_utf8(&data[b"!fdstat:".len()..])
                .ok()
                .and_then(|n| n.parse::<i32>().ok())
            else {
                return Some("FDSTAT:ERR:bad descriptor number".to_owned());
            };
            // SAFETY: only `fstat` is called on it, and ManuallyDrop never
            // closes it (it may be the runner's own descriptor).
            let file = std::mem::ManuallyDrop::new(unsafe { std::fs::File::from_raw_fd(fd) });
            Some(match file.metadata() {
                Ok(meta) => format!("FDSTAT:{}:{}", meta.dev(), meta.ino()),
                // EBADF: nothing open under that number.
                Err(e) if e.raw_os_error() == Some(9) => "FDSTAT:CLOSED".to_owned(),
                Err(e) => format!("FDSTAT:ERR:{e}"),
            })
        }
        b"!spawn" => {
            #[cfg(unix)]
            let mut command = std::process::Command::new("/bin/sh");
            #[cfg(unix)]
            command.args(["-c", "exit 0"]);
            #[cfg(windows)]
            let mut command = std::process::Command::new(win::cmd_exe());
            #[cfg(windows)]
            command.args(["/c", "exit 0"]);
            match command.status() {
                Ok(_) => Some("SPAWN_OK".to_owned()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    Some("SPAWN_MISSING".to_owned())
                }
                Err(_) => Some("SPAWN_DENIED".to_owned()),
            }
        }
        _ => None,
    }
}

/// The Windows halves of the crash commands: no `windows-sys` here (the
/// fixture builds offline from its own tiny dependency set), so the four
/// kernel32 calls are declared by hand.
#[cfg(all(feature = "crash-commands", windows))]
mod win {
    use std::ffi::c_void;
    use std::path::PathBuf;

    type Handle = *mut c_void;

    /// `OVERLAPPED`, with the offset union spelled as its two `u32` halves.
    #[repr(C)]
    struct Overlapped {
        internal: usize,
        internal_high: usize,
        offset: u32,
        offset_high: u32,
        event: Handle,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateEventW(
            attributes: *const c_void,
            manual_reset: i32,
            initial_state: i32,
            name: *const u16,
        ) -> Handle;
        fn WriteFile(
            file: Handle,
            buffer: *const u8,
            len: u32,
            written: *mut u32,
            overlapped: *mut Overlapped,
        ) -> i32;
        fn GetOverlappedResult(
            file: Handle,
            overlapped: *const Overlapped,
            transferred: *mut u32,
            wait: i32,
        ) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
    }

    /// `ERROR_IO_PENDING`: the overlapped write was queued.
    const ERROR_IO_PENDING: i32 = 997;

    /// The runner's channel handle: the value after `--ipc-handle` on its
    /// command line (an inherited handle keeps its value).
    fn channel_handle() -> Option<Handle> {
        let mut args = std::env::args().skip_while(|a| a != "--ipc-handle");
        args.next()?;
        let value: usize = args.next()?.parse().ok()?;
        Some(value as Handle)
    }

    /// Write a frame of an unknown kind (length 1, kind 0xEE) onto the
    /// runner's pipe. The pipe is overlapped, so the write carries its own
    /// event and waits for completion.
    pub(super) fn write_garbage_frame() -> String {
        let Some(pipe) = channel_handle() else {
            return "GARBAGE_NO_CHANNEL".to_owned();
        };
        let frame = [0u8, 0, 0, 1, 0xEE];
        // SAFETY: a fresh unnamed manual-reset event, closed below.
        let event = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
        if event.is_null() {
            return "GARBAGE_FAILED".to_owned();
        }
        let mut overlapped = Overlapped {
            internal: 0,
            internal_high: 0,
            offset: 0,
            offset_high: 0,
            event,
        };
        let mut written = 0u32;
        // SAFETY: `pipe` is the runner's open channel handle; `frame` and
        // `overlapped` outlive the operation, which is waited for below
        // before either goes out of scope.
        let sent = unsafe {
            let ok = WriteFile(pipe, frame.as_ptr(), 5, &mut written, &mut overlapped) != 0;
            ok || (std::io::Error::last_os_error().raw_os_error() == Some(ERROR_IO_PENDING)
                && GetOverlappedResult(pipe, &overlapped, &mut written, 1) != 0)
        };
        // SAFETY: closes the event created above, once.
        unsafe { CloseHandle(event) };
        if sent {
            "GARBAGE_SENT".to_owned()
        } else {
            "GARBAGE_FAILED".to_owned()
        }
    }

    /// `cmd.exe` by full path: the runner's environment has no `PATH`.
    pub(super) fn cmd_exe() -> PathBuf {
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        PathBuf::from(root).join("System32").join("cmd.exe")
    }
}

#[cfg(feature = "escape-probe")]
mod escape;

/// Read an ABI override from `var`: `"major.minor"`, or a raw packed `u32`.
fn abi_override(var: &str) -> Option<u32> {
    let value = std::env::var(var).ok()?;
    AbiVersion::parse(&value)
        .map(AbiVersion::to_packed)
        .or_else(|| value.parse().ok())
}

/// Report the ABI version. Honours `TERMIHUB_TEST_PLUGIN_ABI` so the test can
/// force an incompatible value at load time.
#[no_mangle]
pub extern "C" fn termihub_plugin_abi_version() -> u32 {
    abi_override("TERMIHUB_TEST_PLUGIN_ABI").unwrap_or(FIXTURE_ABI.to_packed())
}

/// `PluginInfo` exactly as ABI 1.0 froze it — what a pre-1.1 plugin writes.
#[cfg(all(feature = "export-init", feature = "abi-1-0"))]
#[repr(C)]
struct PluginInfoV1_0 {
    id: termihub_plugin_api::FfiString,
    name: termihub_plugin_api::FfiString,
    version: termihub_plugin_api::FfiString,
    api_version: u32,
}

/// Write the fixture's metadata as a faithful ABI 1.0 plugin: only the 1.0
/// prefix of the host's (larger) `PluginInfo`.
///
/// # Safety
///
/// `out_info` must be valid and writable for at least the 1.0 prefix.
#[cfg(all(feature = "export-init", feature = "abi-1-0"))]
unsafe fn write_info(out_info: *mut PluginInfo) {
    let info = PluginInfoV1_0 {
        id: "test-echo".into(),
        name: "Test Echo".into(),
        version: "0.1.0".into(),
        api_version: abi_override("TERMIHUB_TEST_PLUGIN_INFO_ABI")
            .unwrap_or(FIXTURE_ABI.to_packed()),
    };
    // SAFETY: caller contract.
    unsafe { out_info.cast::<PluginInfoV1_0>().write(info) };
}

/// Write the fixture's metadata as a current-ABI plugin, honoring the ABI and
/// toolchain overrides.
///
/// # Safety
///
/// `out_info` must be valid and writable.
#[cfg(all(feature = "export-init", not(feature = "abi-1-0")))]
unsafe fn write_info(out_info: *mut PluginInfo) {
    let mut info = PluginInfo::new("test-echo", "Test Echo", "0.1.0");
    if let Some(packed) = abi_override("TERMIHUB_TEST_PLUGIN_INFO_ABI") {
        info.api_version = packed;
    }
    if let Ok(rustc) = std::env::var("TERMIHUB_TEST_PLUGIN_RUSTC") {
        info.rustc = rustc.into();
    }
    if let Ok(panic) = std::env::var("TERMIHUB_TEST_PLUGIN_PANIC") {
        info.panic_strategy = match panic.as_str() {
            "abort" => termihub_plugin_api::PanicStrategy::Abort,
            "unwind" => termihub_plugin_api::PanicStrategy::Unwind,
            _ => termihub_plugin_api::PanicStrategy::Unknown,
        }
        .to_wire();
    }
    // SAFETY: caller contract.
    unsafe { out_info.write(info) };
}

/// Fill in the plugin metadata. Omitted from `--no-default-features` builds so
/// the loader's missing-symbol handling can be tested.
///
/// # Safety
///
/// `out_info` must be a valid, writable `*mut PluginInfo`.
#[cfg(feature = "export-init")]
#[no_mangle]
pub unsafe extern "C" fn termihub_plugin_init(out_info: *mut PluginInfo) -> PluginStatus {
    if out_info.is_null() {
        return PluginStatus::Other;
    }
    // SAFETY: caller guarantees `out_info` is valid and writable.
    unsafe { write_info(out_info) };
    PluginStatus::Ok
}

/// Optional capability-bridge probe driven by the session config, so the
/// host-loader tests can exercise the runtime permission enforcement (#2018)
/// across the real dlopen boundary. Absent for the plain echo scenarios.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ProbeConfig {
    /// One of `"network"`, `"netecho"`, `"connlimit"`, `"readfile"`, `"writefile"`,
    /// `"appendfile"`, `"createfile"`, `"statpath"`, `"listdir"`, `"tls"`
    /// (feature `tls-probe`, #4818); empty means "no probe, just echo".
    probe: String,
    /// Target host for the `network`/`tls` probe (`tls` also verifies it as
    /// the server name).
    probe_host: String,
    /// Target port for the `network`/`netecho`/`connlimit` probe.
    probe_port: u16,
    /// Number of connections the `connlimit` probe opens and holds concurrently.
    probe_count: u16,
    /// Target path for the filesystem probes.
    probe_path: String,
    /// Bytes to write for the `writefile`/`appendfile`/`createfile` probes.
    probe_data: String,
    /// Block inside `create_backend` for this many milliseconds before
    /// answering, so the host-side tests can model a slow plugin connect
    /// (#4323). `0` (the default) answers at once.
    stall_create_ms: u64,
    /// Block inside the backend's `close` for this many milliseconds, so the
    /// host-side tests can model a runner that is slow to answer `Close`
    /// (#4499). `0` (the default) closes at once.
    stall_close_ms: u64,
}

/// Run the requested capability probe through the host `bridge` and report the
/// outcome as a single line on the `output` sink. The test asserts on this line
/// to prove the host actually enforces (or grants) the capability end-to-end.
fn run_probe(cfg: &ProbeConfig, bridge: &PluginHostBridge, output: &PluginOutputSender) {
    match cfg.probe.as_str() {
        "network" => {
            let line = match bridge.open_connection(&cfg.probe_host, cfg.probe_port) {
                Ok(mut stream) => {
                    // Prove the mediated stream is usable, best-effort.
                    let _ = stream.write_all(b"ping");
                    b"NETWORK_OK".to_vec()
                }
                Err(PluginError::PermissionDenied) => b"NETWORK_DENIED".to_vec(),
                Err(_) => b"NETWORK_ERR".to_vec(),
            };
            let _ = output.send(&line);
        }
        "netecho" => {
            // Prove the connection really reaches the peer and back: write
            // `ping`, then read the 4 echoed bytes (the out-of-process bridge
            // hands the plugin a passed or proxied socket, #4183).
            let line = match bridge.open_connection(&cfg.probe_host, cfg.probe_port) {
                Ok(mut stream) => {
                    let mut echoed = [0u8; 4];
                    // On a failure, say which step failed and how (#6122):
                    // the write, or the read after how many bytes; an end of
                    // stream reads as such, not as an error. The ABI reports
                    // every socket error as a bare `Io`, so the line also
                    // carries the OS error the failed call left behind (read
                    // before anything else can overwrite it) and the state of
                    // the socket itself.
                    let outcome = write_all_noting_errno(&mut stream, b"ping")
                        .map_err(|(e, os)| (format!("write: {e}"), os))
                        .and_then(|()| {
                            read_up_to(&mut stream, &mut echoed)
                                .map_err(|(got, e, os)| (format!("read {got}/4: {e}"), os))
                        });
                    match outcome {
                        Ok(()) => {
                            let mut line = b"NETECHO:".to_vec();
                            line.extend_from_slice(&echoed);
                            line
                        }
                        Err((step, os)) => {
                            let os = os.map_or_else(|| "none".to_owned(), |os| os.to_string());
                            let socket = netecho_socket(cfg.probe_port);
                            format!("NETECHO_IO {step} (OS error: {os}); {socket}").into_bytes()
                        }
                    }
                }
                Err(PluginError::PermissionDenied) => b"NETWORK_DENIED".to_vec(),
                Err(_) => b"NETWORK_ERR".to_vec(),
            };
            let _ = output.send(&line);
        }
        "connlimit" => {
            // Open `probe_count` connections and hold them all open at once, so
            // the host's per-session concurrency ceiling (#2028) governs how many
            // succeed. A ceiling refusal now surfaces as the dedicated
            // `ResourceLimit` status (#2030), distinct from a permission denial —
            // only that status counts as `denied` here, so the assertion proves
            // the host reports the new status on the ceiling path. Report the
            // allowed/denied split as a single line.
            let mut held = Vec::new();
            let mut ok = 0u16;
            let mut denied = 0u16;
            for _ in 0..cfg.probe_count {
                match bridge.open_connection(&cfg.probe_host, cfg.probe_port) {
                    Ok(stream) => {
                        ok += 1;
                        held.push(stream);
                    }
                    Err(PluginError::ResourceLimit) => denied += 1,
                    Err(_) => {}
                }
            }
            let _ = output.send(format!("CONNLIMIT:{ok}:{denied}").as_bytes());
            // Hold the streams until after the line is sent, then drop them.
            drop(held);
        }
        #[cfg(feature = "tls-probe")]
        "tls" => {
            // A certificate-verified TLS handshake over a bridged connection,
            // roots from the host's snapshot only (#4818).
            let line = match bridge.open_connection(&cfg.probe_host, cfg.probe_port) {
                Ok(stream) => escape::tls_handshake(stream, &cfg.probe_host),
                Err(e) => format!("TLS_CONNECT_ERR:{e:?}"),
            };
            let _ = output.send(line.as_bytes());
        }
        "readfile" => {
            let line = match bridge.read_file(&cfg.probe_path) {
                Ok(bytes) => {
                    let mut line = b"READ_OK:".to_vec();
                    line.extend_from_slice(&bytes);
                    line
                }
                Err(PluginError::PermissionDenied) => b"READ_DENIED".to_vec(),
                Err(_) => b"READ_ERR".to_vec(),
            };
            let _ = output.send(&line);
        }
        "writefile" | "appendfile" | "createfile" => {
            let mode = match cfg.probe.as_str() {
                "appendfile" => PluginWriteMode::Append,
                "createfile" => PluginWriteMode::CreateNew,
                _ => PluginWriteMode::Truncate,
            };
            let line = match bridge.write_file(&cfg.probe_path, cfg.probe_data.as_bytes(), mode) {
                Ok(()) => b"WRITE_OK".to_vec(),
                Err(PluginError::PermissionDenied) => b"WRITE_DENIED".to_vec(),
                Err(_) => b"WRITE_ERR".to_vec(),
            };
            let _ = output.send(&line);
        }
        "statpath" => {
            let line = match bridge.stat(&cfg.probe_path) {
                Ok(meta) if meta.exists && meta.is_dir => b"STAT_DIR".to_vec(),
                Ok(meta) if meta.exists => format!("STAT_FILE:{}", meta.len).into_bytes(),
                Ok(_) => b"STAT_ABSENT".to_vec(),
                Err(PluginError::PermissionDenied) => b"STAT_DENIED".to_vec(),
                Err(_) => b"STAT_ERR".to_vec(),
            };
            let _ = output.send(&line);
        }
        "listdir" => {
            let line = match bridge.list_dir(&cfg.probe_path) {
                Ok(mut entries) => {
                    entries.sort();
                    format!("LIST_OK:{}", entries.join(",")).into_bytes()
                }
                Err(PluginError::PermissionDenied) => b"LIST_DENIED".to_vec(),
                Err(_) => b"LIST_ERR".to_vec(),
            };
            let _ = output.send(&line);
        }
        "listdirsummary" => {
            // A listing too large to echo (#4220): its size and an FNV-1a
            // digest of the sorted names, each followed by `\n`.
            let line = match bridge.list_dir(&cfg.probe_path) {
                Ok(mut entries) => {
                    entries.sort();
                    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
                    for byte in entries.iter().flat_map(|e| e.bytes().chain(*b"\n")) {
                        hash = (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3);
                    }
                    format!("LIST_SUMMARY:{}:{hash:016x}", entries.len()).into_bytes()
                }
                Err(PluginError::PermissionDenied) => b"LIST_DENIED".to_vec(),
                Err(_) => b"LIST_ERR".to_vec(),
            };
            let _ = output.send(&line);
        }
        _ => {}
    }
}

/// Create an [`EchoBackend`] session.
///
/// If the config declares a `probe`, first exercise the host capability `bridge`
/// and report the outcome on `output` (the #2018 runtime-enforcement path);
/// otherwise the `bridge` is simply dropped and the backend is a plain echo.
///
/// # Safety
///
/// `out_backend` must be a valid, writable `*mut PluginBackend`.
#[no_mangle]
pub unsafe extern "C" fn termihub_plugin_create_backend(
    config: *const PluginSessionConfig,
    output: PluginOutputSender,
    bridge: PluginHostBridge,
    out_backend: *mut PluginBackend,
) -> PluginStatus {
    if out_backend.is_null() {
        return PluginStatus::Other;
    }

    // Parse the optional probe config (absent/empty => plain echo).
    let cfg = if config.is_null() {
        ProbeConfig::default()
    } else {
        // SAFETY: caller guarantees `config` is valid for the call; `config_json`
        // borrows host-owned memory that outlives this function.
        let json = unsafe { (*config).config_json.as_str() };
        serde_json::from_str::<ProbeConfig>(json).unwrap_or_default()
    };
    if cfg.stall_create_ms > 0 {
        // A slow connect: the runner's plugin-call thread is held here.
        std::thread::sleep(std::time::Duration::from_millis(cfg.stall_create_ms));
    }
    if cfg.probe == "settings" {
        // Report the plugin-level settings the host delivered (PLG-008) as a
        // single line, so a test can assert they crossed the real ABI boundary.
        let settings_json = if config.is_null() {
            ""
        } else {
            // SAFETY: caller guarantees `config` is valid for the call;
            // `settings_json` borrows host-owned memory that outlives this call.
            unsafe { (*config).settings_json.as_str() }
        };
        let mut line = b"SETTINGS:".to_vec();
        line.extend_from_slice(settings_json.as_bytes());
        let _ = output.send(&line);
    } else if cfg.probe == "context" {
        let line = context_probe_line(config);
        let _ = output.send(line.as_bytes());
    } else if !cfg.probe.is_empty() {
        run_probe(&cfg, &bridge, &output);
    }
    let services = session_services(config);
    // The echo backend keeps no network/filesystem state, so the bridge is done.
    drop(bridge);

    let backend = PluginBackend::from_boxed(Box::new(EchoBackend {
        output,
        alive: AtomicBool::new(true),
        services,
        stall_close_ms: cfg.stall_close_ms,
    }));
    // SAFETY: caller guarantees `out_backend` is valid and writable.
    unsafe {
        out_backend.write(backend);
    }
    PluginStatus::Ok
}

/// Report the ABI 1.1 host context as `CTX:<host version>|<data dir>|<data
/// dir writable>|<cancelled>|<log status>`, logging a line through it. A 1.0
/// build never reads the context and reports `CTX:none`.
#[cfg(not(feature = "abi-1-0"))]
fn context_probe_line(config: *const PluginSessionConfig) -> String {
    if config.is_null() {
        return "CTX:none".to_owned();
    }
    // SAFETY: an ABI 1.1 plugin on a 1.1+ host, during the create call.
    let Some(ctx) = (unsafe { (*config).context() }) else {
        return "CTX:none".to_owned();
    };
    let data_dir = ctx
        .data_dir
        .as_ref()
        .map(|d| d.display().to_string())
        .unwrap_or_else(|| "-".to_owned());
    let writable = ctx
        .data_dir
        .as_ref()
        .is_some_and(|d| std::fs::write(d.join("probe.txt"), b"ok").is_ok());
    let log = ctx
        .services
        .log(termihub_plugin_api::PluginLogLevel::Info, "context probe")
        .is_ok();
    format!(
        "CTX:{}|{}|{}|{}|{}",
        ctx.host_version,
        data_dir,
        writable,
        ctx.services.is_cancelled(),
        log
    )
}

#[cfg(feature = "abi-1-0")]
fn context_probe_line(_config: *const PluginSessionConfig) -> String {
    "CTX:none".to_owned()
}

/// Keep the session's host services (ABI 1.1) for the `?cancelled` query.
#[cfg(not(feature = "abi-1-0"))]
fn session_services(config: *const PluginSessionConfig) -> Option<PluginHostServices> {
    if config.is_null() {
        return None;
    }
    // SAFETY: an ABI 1.1 plugin on a 1.1+ host, during the create call.
    unsafe { (*config).context() }.map(|ctx| ctx.services)
}

#[cfg(feature = "abi-1-0")]
fn session_services(_config: *const PluginSessionConfig) -> Option<PluginHostServices> {
    None
}

/// Process-wide cleanup before unload. Nothing to do for the echo fixture.
#[no_mangle]
pub extern "C" fn termihub_plugin_shutdown() {}

/// How many `EINTR`s in a row [`read_up_to`] / [`write_all_noting_errno`]
/// re-issue before treating the interruption as a failure (#6482).
const MAX_EINTR: usize = 1024;

/// Fill `buf` from `stream`; on a failure, how many bytes arrived, why (`end
/// of stream` when the peer closed it) and the OS error the failed call left
/// (`None` for an end of stream).
fn read_up_to(
    stream: &mut impl Read,
    buf: &mut [u8],
) -> Result<(), (usize, String, Option<std::io::Error>)> {
    let mut got = 0;
    let mut interrupts = 0;
    while got < buf.len() {
        match stream.read(&mut buf[got..]) {
            Ok(0) => return Err((got, "end of stream".to_owned(), None)),
            Ok(n) => got += n,
            // A signal interrupted the call (#6482): re-issue it (bounded).
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted && interrupts < MAX_EINTR => {
                interrupts += 1;
            }
            Err(e) => {
                let os = std::io::Error::last_os_error();
                return Err((got, e.to_string(), Some(os)));
            }
        }
    }
    Ok(())
}

/// `write_all` that also returns the OS error a failed write left behind.
fn write_all_noting_errno(
    stream: &mut impl Write,
    mut data: &[u8],
) -> Result<(), (String, Option<std::io::Error>)> {
    let mut interrupts = 0;
    while !data.is_empty() {
        match stream.write(data) {
            Ok(0) => return Err(("wrote 0 bytes".to_owned(), None)),
            Ok(n) => data = &data[n..],
            // A signal interrupted the call (#6482): re-issue it (bounded).
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted && interrupts < MAX_EINTR => {
                interrupts += 1;
            }
            Err(e) => {
                let os = std::io::Error::last_os_error();
                return Err((e.to_string(), Some(os)));
            }
        }
    }
    Ok(())
}

/// Describe this process's socket connected to `127.0.0.1:port`, for a failed
/// `netecho` (#6122): its descriptor, local address (the echo server logs the
/// peer it accepted, so the two can be matched), pending socket error and
/// whether it is non-blocking. Says so when no such socket is open: the
/// passed descriptor was closed or never arrived.
#[cfg(unix)]
fn netecho_socket(port: u16) -> String {
    use std::os::raw::{c_int, c_void};
    extern "C" {
        fn getpeername(fd: c_int, addr: *mut c_void, len: *mut u32) -> c_int;
        fn getsockname(fd: c_int, addr: *mut c_void, len: *mut u32) -> c_int;
        fn getsockopt(
            fd: c_int,
            level: c_int,
            name: c_int,
            val: *mut c_void,
            len: *mut u32,
        ) -> c_int;
        fn fcntl(fd: c_int, cmd: c_int, ...) -> c_int;
    }
    #[cfg(target_os = "linux")]
    const SOL_SOCKET: c_int = 1;
    #[cfg(target_os = "linux")]
    const SO_ERROR: c_int = 4;
    #[cfg(target_os = "linux")]
    const O_NONBLOCK: c_int = 0o4000;
    #[cfg(not(target_os = "linux"))]
    const SOL_SOCKET: c_int = 0xffff;
    #[cfg(not(target_os = "linux"))]
    const SO_ERROR: c_int = 0x1007;
    #[cfg(not(target_os = "linux"))]
    const O_NONBLOCK: c_int = 0x4;
    const F_GETFL: c_int = 3;
    const AF_INET: u16 = 2;

    /// `(family, port, IPv4 address)` of a `sockaddr` buffer: BSD puts a
    /// length byte before a one-byte family, Linux has a two-byte family.
    fn parse(buf: &[u8; 128]) -> (u16, u16, [u8; 4]) {
        let family = if cfg!(target_os = "linux") {
            u16::from_ne_bytes([buf[0], buf[1]])
        } else {
            u16::from(buf[1])
        };
        let port = u16::from_be_bytes([buf[2], buf[3]]);
        (family, port, [buf[4], buf[5], buf[6], buf[7]])
    }

    for fd in 0..1024 {
        let mut peer = [0u8; 128];
        let mut len = 128u32;
        // SAFETY: a writable buffer of `len` bytes.
        if unsafe { getpeername(fd, peer.as_mut_ptr().cast(), &mut len) } != 0 {
            continue;
        }
        let (family, peer_port, peer_ip) = parse(&peer);
        if family != AF_INET || peer_port != port || peer_ip != [127, 0, 0, 1] {
            continue;
        }
        let mut local = [0u8; 128];
        let mut len = 128u32;
        // SAFETY: as above.
        let local = if unsafe { getsockname(fd, local.as_mut_ptr().cast(), &mut len) } == 0 {
            let (_, port, [a, b, c, d]) = parse(&local);
            format!("{a}.{b}.{c}.{d}:{port}")
        } else {
            format!("unknown ({})", std::io::Error::last_os_error())
        };
        let mut error: c_int = 0;
        let mut len = 4u32;
        // SAFETY: an `int` out-parameter of `len` bytes.
        let pending =
            if unsafe { getsockopt(fd, SOL_SOCKET, SO_ERROR, (&raw mut error).cast(), &mut len) }
                == 0
            {
                if error == 0 {
                    "none".to_owned()
                } else {
                    std::io::Error::from_raw_os_error(error).to_string()
                }
            } else {
                format!("unknown ({})", std::io::Error::last_os_error())
            };
        // SAFETY: `F_GETFL` takes no argument.
        let flags = unsafe { fcntl(fd, F_GETFL) };
        let nonblocking = if flags < 0 {
            "unknown".to_owned()
        } else {
            (flags & O_NONBLOCK != 0).to_string()
        };
        return format!(
            "socket: fd {fd}, {local} -> 127.0.0.1:{port}, pending error: {pending}, \
             non-blocking {nonblocking}"
        );
    }
    format!("socket: none connected to 127.0.0.1:{port} is open in this process")
}

/// Windows: the passed socket is driven without Winsock (#4219); nothing to
/// inspect here.
#[cfg(not(unix))]
fn netecho_socket(_port: u16) -> String {
    "socket: not inspected on this platform".to_owned()
}

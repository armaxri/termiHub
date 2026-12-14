//! Exclusive use of a serial port (#7109).
//!
//! Windows opens a COM port exclusively by itself (`CreateFile` with no
//! sharing). On Unix `open()` does not, so two programs — or two termiHub
//! tabs — could hold the same tty and split its bytes between them. A
//! [`SerialPortLock`] closes that gap with two locks on a second descriptor of
//! the port, held for as long as the session holds the port:
//!
//! - `flock(LOCK_EX | LOCK_NB)`, the advisory lock `picocom`, `tio` and
//!   pyserial's `exclusive=True` take too, so a port one of them holds is
//!   refused here and the other way round;
//! - `ioctl(TIOCEXCL)` once the session's own descriptor is open, so the tty
//!   driver refuses any further `open()` with `EBUSY` — also from programs
//!   that take no advisory lock (root is exempt on Linux).
//!
//! The lock is a second descriptor rather than the session's own one because
//! `serial2-tokio` does not expose its descriptor. Both locks are released
//! when the lock is dropped.
//!
//! When the port is busy, [`busy_port_owner`] names the program holding it
//! where that is cheap: `/proc/*/fd` on Linux, `lsof` on macOS, each bounded
//! by [`OWNER_LOOKUP_BUDGET`].
//!
//! # Port probers (#7440)
//!
//! Some background services open every newly plugged serial port on their
//! own: ModemManager sends AT commands to find modems, brltty looks for
//! braille displays. While one holds the port, the bytes a device sends can
//! reach the service instead of termiHub. On a USB loopback adapter right
//! after a replug, the first echo was lost this way.
//!
//! - A prober that opens the port **after** termiHub is kept out by
//!   `TIOCEXCL`, unless it runs as root: Linux lets a process with
//!   `CAP_SYS_ADMIN` open an exclusive tty anyway, and ModemManager runs as
//!   root. Only the udev flag `ID_MM_DEVICE_IGNORE` keeps ModemManager away
//!   for sure; [`port_prober_advisory`] reports it as a
//!   [`SerialPortAdvisory`] the desktop shows on the tab (#7497), and
//!   [`check_port_prober_advisory`] also logs a warning naming it.
//! - A prober that opened the port **before** termiHub (ModemManager takes
//!   `TIOCEXCL` itself) makes the open fail with `EBUSY`. A user process
//!   cannot see a root process's descriptors, so the owner lookup finds
//!   nobody; [`running_port_prober`] names the running prober instead, so the
//!   busy message points at the likely cause. A reopen after a replug retries
//!   a busy port on the reconnect policy, so a short probe only delays it.

use std::time::Duration;

use crate::connection::SerialPortAdvisory;
use crate::session::serial_trace::TtyQueueDepths;

/// How long [`busy_port_owner`] may look for the program holding a port.
pub const OWNER_LOOKUP_BUDGET: Duration = Duration::from_millis(750);

/// Exclusive hold on a serial port, released on drop (see the module docs).
///
/// A no-op on platforms whose `open()` is already exclusive (Windows).
#[derive(Debug)]
pub struct SerialPortLock {
    #[cfg(unix)]
    fd: std::os::fd::OwnedFd,
}

#[cfg(unix)]
impl SerialPortLock {
    /// Take the advisory lock on the port at `path`, before the session opens it.
    ///
    /// # Errors
    ///
    /// The `open()` error of the port (so a missing port reads as not found
    /// and a port another program opened exclusively as `EBUSY`), or `EBUSY`
    /// when another process holds the advisory lock. A file system that has
    /// no `flock` is not an error: the `TIOCEXCL` step still applies.
    pub fn acquire(path: &str) -> std::io::Result<Self> {
        use std::os::fd::AsRawFd;
        use std::os::unix::fs::OpenOptionsExt;

        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .custom_flags(libc::O_NONBLOCK | libc::O_NOCTTY | libc::O_CLOEXEC)
            .open(path)?;
        // SAFETY: `file` is an open descriptor owned for the whole call.
        let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
        if rc != 0 {
            let err = std::io::Error::last_os_error();
            if let Some(busy) = flock_refusal(&err) {
                return Err(busy);
            }
        }
        Ok(Self { fd: file.into() })
    }

    /// Ask the tty driver to refuse every further `open()` of the port
    /// (`TIOCEXCL`). Call it once the session's own descriptor is open.
    /// Best effort: a device that is not a tty keeps the advisory lock only.
    pub fn make_exclusive(&self) {
        use std::os::fd::AsRawFd;
        // SAFETY: the descriptor is open for the lifetime of `self`; TIOCEXCL
        // takes no argument.
        let rc = unsafe { libc::ioctl(self.fd.as_raw_fd(), libc::TIOCEXCL as _) };
        if rc != 0 {
            tracing::debug!(
                error = %std::io::Error::last_os_error(),
                "TIOCEXCL refused; the port keeps its advisory lock only"
            );
        }
    }
}

impl SerialPortLock {
    /// Discard the bytes queued for the device on this tty (`tcflush(TCOFLUSH)`),
    /// keeping what the device sent (#7509). The output queue belongs to the
    /// tty, so the lock's own descriptor flushes the session's queue too.
    ///
    /// This does not go through serial2-tokio: its `discard_output_buffer`
    /// (0.1.27) calls `discard_input_buffer`, so it flushes the input queue.
    ///
    /// # Errors
    ///
    /// The `tcflush` error, e.g. `ENOTTY` for a device that is not a tty.
    #[cfg(unix)]
    pub fn discard_output(&self) -> std::io::Result<()> {
        use std::os::fd::AsRawFd;
        // SAFETY: the descriptor is open for the lifetime of `self`.
        if unsafe { libc::tcflush(self.fd.as_raw_fd(), libc::TCIFLUSH) } == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }

    /// The tty's queue depths now (#7509), for the serial first-bytes trace.
    /// The queues belong to the tty, so the lock's own descriptor reads the
    /// same ones as the session's. `None` where the platform does not tell.
    pub fn queue_depths(&self) -> Option<TtyQueueDepths> {
        #[cfg(any(target_os = "linux", target_os = "android", target_os = "macos"))]
        {
            use std::os::fd::AsRawFd;
            let fd = self.fd.as_raw_fd();
            let mut unread: libc::c_int = 0;
            let mut unsent: libc::c_int = 0;
            // SAFETY: the descriptor is open for the lifetime of `self`; both
            // ioctls write one `int` through the valid pointer given.
            let ok = unsafe {
                libc::ioctl(fd, libc::FIONREAD as _, &mut unread) == 0
                    && libc::ioctl(fd, libc::TIOCOUTQ as _, &mut unsent) == 0
            };
            ok.then(|| TtyQueueDepths {
                unread: u32::try_from(unread).unwrap_or(0),
                unsent: u32::try_from(unsent).unwrap_or(0),
            })
        }
        #[cfg(not(any(target_os = "linux", target_os = "android", target_os = "macos")))]
        {
            None
        }
    }
}

#[cfg(unix)]
impl Drop for SerialPortLock {
    /// Clear `TIOCEXCL`, so the next `open()` of the port is allowed again even
    /// while the session's own descriptor is still being closed. Closing the
    /// descriptor then releases the advisory lock.
    fn drop(&mut self) {
        use std::os::fd::AsRawFd;
        // SAFETY: the descriptor is still open here; TIOCNXCL takes no argument.
        unsafe {
            libc::ioctl(self.fd.as_raw_fd(), libc::TIOCNXCL as _);
        }
    }
}

#[cfg(not(unix))]
impl SerialPortLock {
    /// No-op: the platform's `open()` is already exclusive.
    ///
    /// # Errors
    ///
    /// Never fails.
    pub fn acquire(_path: &str) -> std::io::Result<Self> {
        Ok(Self {})
    }

    /// No-op: the platform's `open()` is already exclusive.
    pub fn make_exclusive(&self) {}
}

/// What a failed `flock(LOCK_EX | LOCK_NB)` means: `Some(EBUSY)` when another
/// process holds the lock, `None` when the device or file system has no
/// `flock` (the open goes on without it).
#[cfg(unix)]
fn flock_refusal(err: &std::io::Error) -> Option<std::io::Error> {
    match err.raw_os_error() {
        Some(code) if code == libc::EWOULDBLOCK || code == libc::EAGAIN => {
            Some(std::io::Error::from_raw_os_error(libc::EBUSY))
        }
        _ => None,
    }
}

/// The program holding a busy port, as far as the platform tells cheaply.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PortOwner {
    /// The program's name (`screen`, `minicom`, …).
    pub name: String,
    /// Its process id.
    pub pid: u32,
}

impl std::fmt::Display for PortOwner {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} (PID {})", self.name, self.pid)
    }
}

/// Best-effort name of the program holding the serial port at `path`, found
/// within [`OWNER_LOOKUP_BUDGET`]. `None` when it is not found in time, the
/// platform has no cheap way to tell, or only this process holds the port.
pub fn busy_port_owner(path: &str) -> Option<PortOwner> {
    #[cfg(target_os = "linux")]
    {
        let deadline = std::time::Instant::now() + OWNER_LOOKUP_BUDGET;
        let target = std::fs::canonicalize(path).ok()?;
        find_owner_in_proc(
            std::path::Path::new("/proc"),
            &target,
            std::process::id(),
            deadline,
        )
    }
    #[cfg(target_os = "macos")]
    {
        let output = run_bounded(
            std::process::Command::new("/usr/sbin/lsof")
                .args(["-n", "-P", "-F", "pc", "--"])
                .arg(path),
            OWNER_LOOKUP_BUDGET,
        )?;
        parse_lsof_fields(&output, std::process::id())
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = path;
        None
    }
}

/// Background services known to open newly plugged serial ports on their own
/// (see the module docs), by their `comm` name.
pub const KNOWN_PORT_PROBERS: &[&str] = &["ModemManager", "brltty"];

/// Whether `name` is one of the [`KNOWN_PORT_PROBERS`].
pub fn is_port_prober(name: &str) -> bool {
    KNOWN_PORT_PROBERS.contains(&name)
}

/// The name of a running port prober (ModemManager, brltty), looked up within
/// [`OWNER_LOOKUP_BUDGET`]. Linux only: process names in `/proc/*/comm` are
/// readable for every process, root's included. `None` elsewhere, or when
/// none runs.
pub fn running_port_prober() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        find_prober_in_proc(
            std::path::Path::new("/proc"),
            std::time::Instant::now() + OWNER_LOOKUP_BUDGET,
        )
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

/// The service whose probe the [`SerialPortAdvisory`] warns about: it runs as
/// root, so `TIOCEXCL` does not keep it out (see the module docs).
pub const MODEM_MANAGER: &str = "ModemManager";

/// What the port-prober advisory needs to know about the host (#7497), as a
/// seam so the decision is tested without a real `/proc` or udev database.
pub trait PortProberHost {
    /// Whether ModemManager runs on this host.
    fn modem_manager_running(&self) -> bool;
    /// Whether udev tells ModemManager to ignore the port at `path`
    /// (`ID_MM_DEVICE_IGNORE=1`).
    fn modem_manager_ignores(&self, path: &str) -> bool;
}

/// The real host: `/proc` and the udev database on Linux. ModemManager runs
/// only on Linux, so elsewhere it never runs.
#[derive(Debug, Clone, Copy, Default)]
pub struct SystemPortProbers;

impl PortProberHost for SystemPortProbers {
    fn modem_manager_running(&self) -> bool {
        #[cfg(target_os = "linux")]
        {
            find_comm_in_proc(
                std::path::Path::new("/proc"),
                std::time::Instant::now() + OWNER_LOOKUP_BUDGET,
                |name| name == MODEM_MANAGER,
            )
            .is_some()
        }
        #[cfg(not(target_os = "linux"))]
        {
            false
        }
    }

    fn modem_manager_ignores(&self, path: &str) -> bool {
        #[cfg(target_os = "linux")]
        {
            modem_manager_ignores(path)
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = path;
            false
        }
    }
}

/// The advisory for the serial port at `path` (#7497): `Some` when
/// ModemManager runs on `host` and udev does not tell it to ignore the port.
/// It runs as root, so `TIOCEXCL` does not keep it from opening the port and
/// taking the bytes the device sends right after a (re)connect (#7440).
pub fn port_prober_advisory(path: &str, host: &dyn PortProberHost) -> Option<SerialPortAdvisory> {
    if !host.modem_manager_running() || host.modem_manager_ignores(path) {
        return None;
    }
    Some(SerialPortAdvisory {
        port: path.to_string(),
        prober: MODEM_MANAGER.to_string(),
    })
}

/// [`port_prober_advisory`] on this host, logging a warning when there is
/// one. Called after a serial port opened.
pub fn check_port_prober_advisory(path: &str) -> Option<SerialPortAdvisory> {
    let advisory = port_prober_advisory(path, &SystemPortProbers);
    if advisory.is_some() {
        tracing::warn!(
            port = path,
            "ModemManager is running and may open this serial port (it runs as root, so the \
             exclusive lock does not keep it out); bytes the device sends while it probes \
             can be lost. Set ENV{{ID_MM_DEVICE_IGNORE}}=\"1\" for the device in a udev rule"
        );
    }
    advisory
}

/// Whether udev marked the character device at `path` with
/// `ID_MM_DEVICE_IGNORE=1`, read from `/run/udev/data/c<major>:<minor>`.
#[cfg(target_os = "linux")]
fn modem_manager_ignores(path: &str) -> bool {
    use std::os::unix::fs::MetadataExt;
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    let (major, minor) = linux_dev_major_minor(meta.rdev());
    std::fs::read_to_string(format!("/run/udev/data/c{major}:{minor}"))
        .is_ok_and(|data| udev_data_ignores_modem_manager(&data))
}

/// Whether a udev database entry carries `E:ID_MM_DEVICE_IGNORE=1`.
#[cfg(any(target_os = "linux", test))]
fn udev_data_ignores_modem_manager(data: &str) -> bool {
    data.lines()
        .any(|line| line.trim() == "E:ID_MM_DEVICE_IGNORE=1")
}

/// Split a Linux `dev_t` into major and minor, as glibc's `major()` /
/// `minor()` do.
#[cfg(any(target_os = "linux", test))]
fn linux_dev_major_minor(dev: u64) -> (u64, u64) {
    let major = ((dev >> 8) & 0xfff) | ((dev >> 32) & !0xfff);
    let minor = (dev & 0xff) | ((dev >> 12) & !0xff);
    (major, minor)
}

/// The first process under `proc_root` whose `comm` is a known port prober.
/// Stops at `deadline`.
#[cfg(any(target_os = "linux", all(test, unix)))]
fn find_prober_in_proc(
    proc_root: &std::path::Path,
    deadline: std::time::Instant,
) -> Option<String> {
    find_comm_in_proc(proc_root, deadline, is_port_prober)
}

/// The `comm` of the first process under `proc_root` that `wanted` accepts.
/// Stops at `deadline`.
#[cfg(any(target_os = "linux", all(test, unix)))]
fn find_comm_in_proc(
    proc_root: &std::path::Path,
    deadline: std::time::Instant,
    wanted: impl Fn(&str) -> bool,
) -> Option<String> {
    for entry in std::fs::read_dir(proc_root).ok()?.flatten() {
        if std::time::Instant::now() >= deadline {
            return None;
        }
        let is_pid = entry
            .file_name()
            .to_str()
            .is_some_and(|n| n.parse::<u32>().is_ok());
        if !is_pid {
            continue;
        }
        let Ok(comm) = std::fs::read_to_string(entry.path().join("comm")) else {
            continue;
        };
        let name = comm.trim();
        if wanted(name) {
            return Some(name.to_string());
        }
    }
    None
}

/// Scan `<proc_root>/<pid>/fd/*` for a descriptor pointing at `target` and
/// name its process from `<proc_root>/<pid>/comm`. Skips `self_pid` and every
/// process whose descriptors cannot be read (other users'). Stops at
/// `deadline`.
#[cfg(any(target_os = "linux", all(test, unix)))]
fn find_owner_in_proc(
    proc_root: &std::path::Path,
    target: &std::path::Path,
    self_pid: u32,
    deadline: std::time::Instant,
) -> Option<PortOwner> {
    for entry in std::fs::read_dir(proc_root).ok()?.flatten() {
        if std::time::Instant::now() >= deadline {
            return None;
        }
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|n| n.parse::<u32>().ok())
        else {
            continue;
        };
        if pid == self_pid {
            continue;
        }
        let Ok(fds) = std::fs::read_dir(entry.path().join("fd")) else {
            continue;
        };
        let holds = fds
            .flatten()
            .any(|fd| std::fs::read_link(fd.path()).is_ok_and(|link| link == target));
        if holds {
            let name = std::fs::read_to_string(entry.path().join("comm"))
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            if !name.is_empty() {
                return Some(PortOwner { name, pid });
            }
        }
    }
    None
}

/// Parse `lsof -F pc` output (`p<pid>` then `c<command>` lines per process)
/// into the first process other than `self_pid`.
#[cfg(any(target_os = "macos", test))]
fn parse_lsof_fields(output: &str, self_pid: u32) -> Option<PortOwner> {
    let mut pid: Option<u32> = None;
    for line in output.lines() {
        if let Some(rest) = line.strip_prefix('p') {
            pid = rest.trim().parse().ok();
        } else if let Some(name) = line.strip_prefix('c') {
            let name = name.trim();
            if let Some(p) = pid.filter(|p| *p != self_pid) {
                if !name.is_empty() {
                    return Some(PortOwner {
                        name: name.to_string(),
                        pid: p,
                    });
                }
            }
        }
    }
    None
}

/// Run `command` and return its stdout, or `None` when it fails to start,
/// exits unsuccessfully with no output, or outlives `budget` (then it is
/// killed).
#[cfg(target_os = "macos")]
fn run_bounded(command: &mut std::process::Command, budget: Duration) -> Option<String> {
    use std::io::Read;
    use std::process::Stdio;

    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = std::time::Instant::now() + budget;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(10));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let mut out = String::new();
    child.stdout.take()?.read_to_string(&mut out).ok()?;
    Some(out)
}

#[cfg(test)]
#[path = "serial_lock_tests.rs"]
pub(crate) mod tests;

//! Tests for [`super::SerialPortLock`] and the busy-port owner lookup (#7109).

use super::*;

#[test]
fn port_owner_displays_name_and_pid() {
    let owner = PortOwner {
        name: "screen".into(),
        pid: 4211,
    };
    assert_eq!(owner.to_string(), "screen (PID 4211)");
}

#[test]
fn lsof_fields_name_the_first_other_process() {
    let out = "p100\ncthub\np4211\ncscreen\n";
    assert_eq!(
        parse_lsof_fields(out, 100),
        Some(PortOwner {
            name: "screen".into(),
            pid: 4211
        })
    );
}

#[test]
fn lsof_fields_without_another_process_name_nobody() {
    assert_eq!(parse_lsof_fields("p100\ncthub\n", 100), None);
    assert_eq!(parse_lsof_fields("", 100), None);
    assert_eq!(parse_lsof_fields("garbage\n", 100), None);
}

#[cfg(unix)]
mod proc_scan {
    use super::*;
    use std::path::Path;
    use std::time::{Duration, Instant};

    /// A fake `/proc` with one process `pid` named `comm` whose fd 3 points at `target`.
    fn fake_process(root: &Path, pid: u32, comm: &str, target: &Path) {
        let fd_dir = root.join(pid.to_string()).join("fd");
        std::fs::create_dir_all(&fd_dir).expect("fd dir");
        std::os::unix::fs::symlink(target, fd_dir.join("3")).expect("symlink");
        std::fs::write(root.join(pid.to_string()).join("comm"), format!("{comm}\n")).expect("comm");
    }

    fn later() -> Instant {
        Instant::now() + Duration::from_secs(5)
    }

    #[test]
    fn finds_the_process_holding_the_port() {
        let root = tempfile::tempdir().expect("tempdir");
        let port = Path::new("/dev/ttyUSB0");
        fake_process(root.path(), 77, "other", Path::new("/dev/null"));
        fake_process(root.path(), 4211, "minicom", port);
        std::fs::create_dir_all(root.path().join("self")).expect("non-numeric entry");
        assert_eq!(
            find_owner_in_proc(root.path(), port, 1, later()),
            Some(PortOwner {
                name: "minicom".into(),
                pid: 4211
            })
        );
    }

    #[test]
    fn skips_this_process() {
        let root = tempfile::tempdir().expect("tempdir");
        let port = Path::new("/dev/ttyUSB0");
        fake_process(root.path(), 50, "termihub", port);
        assert_eq!(find_owner_in_proc(root.path(), port, 50, later()), None);
    }

    #[test]
    fn stops_at_the_deadline() {
        let root = tempfile::tempdir().expect("tempdir");
        let port = Path::new("/dev/ttyUSB0");
        fake_process(root.path(), 4211, "minicom", port);
        assert_eq!(
            find_owner_in_proc(root.path(), port, 1, Instant::now()),
            None
        );
    }
}

/// Locks taken on the slave side of a real pseudo-terminal pair — no serial
/// device needed.
#[cfg(unix)]
mod pty {
    use super::*;
    use std::os::fd::{FromRawFd, OwnedFd};
    use std::sync::Mutex;

    /// `ptsname` returns a static buffer; serialize the tests that call it.
    static PTSNAME: Mutex<()> = Mutex::new(());

    /// A pty master (kept open so the slave stays usable) and the slave's path.
    pub(crate) struct Pty {
        _master: OwnedFd,
        pub(crate) path: String,
    }

    pub(crate) fn open_pty() -> Pty {
        let _guard = PTSNAME.lock().unwrap_or_else(|e| e.into_inner());
        // SAFETY: plain libc pty setup; every return code is checked and the
        // master fd is owned by `OwnedFd` right after it is created.
        unsafe {
            let master = libc::posix_openpt(libc::O_RDWR | libc::O_NOCTTY);
            assert!(
                master >= 0,
                "posix_openpt: {}",
                std::io::Error::last_os_error()
            );
            let master_fd = OwnedFd::from_raw_fd(master);
            assert_eq!(libc::grantpt(master), 0);
            assert_eq!(libc::unlockpt(master), 0);
            let name = libc::ptsname(master);
            assert!(!name.is_null());
            let path = std::ffi::CStr::from_ptr(name)
                .to_string_lossy()
                .into_owned();
            Pty {
                _master: master_fd,
                path,
            }
        }
    }

    #[cfg(target_os = "linux")]
    fn is_root() -> bool {
        // SAFETY: geteuid has no preconditions.
        unsafe { libc::geteuid() == 0 }
    }

    fn assert_busy(err: &std::io::Error) {
        assert_eq!(err.raw_os_error(), Some(libc::EBUSY), "{err}");
    }

    #[test]
    fn second_lock_on_the_same_port_is_busy() {
        let pty = open_pty();
        let first = SerialPortLock::acquire(&pty.path).expect("first lock");
        let err = SerialPortLock::acquire(&pty.path).expect_err("second lock must fail");
        assert_busy(&err);
        drop(first);
    }

    #[test]
    fn dropping_the_lock_frees_the_port() {
        let pty = open_pty();
        let first = SerialPortLock::acquire(&pty.path).expect("first lock");
        first.make_exclusive();
        drop(first);
        let again = SerialPortLock::acquire(&pty.path).expect("lock after release");
        drop(again);
        std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&pty.path)
            .expect("plain open after release");
    }

    /// Linux only: XNU's pty driver checks `TS_XCLUDE` the other way round
    /// (it refuses root, not other users), so a macOS pty cannot show this;
    /// macOS serial drivers (IOSerialFamily) honour `TIOCEXCL` as documented.
    #[cfg(target_os = "linux")]
    #[test]
    fn exclusive_port_refuses_a_plain_open() {
        if is_root() {
            // Root is exempt from TIOCEXCL on Linux.
            return;
        }
        let pty = open_pty();
        let lock = SerialPortLock::acquire(&pty.path).expect("lock");
        lock.make_exclusive();
        let err = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&pty.path)
            .expect_err("open of an exclusive tty must fail");
        assert_busy(&err);
        drop(lock);
    }

    /// The owner lookup names another process that holds the port open.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn owner_lookup_names_the_holding_program() {
        let pty = open_pty();
        let held = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&pty.path)
            .expect("open pty for the child");
        let mut child = std::process::Command::new("sleep")
            .arg("10")
            .stdin(held)
            .spawn()
            .expect("spawn sleep");
        // The lookup is best effort and bounded; retry briefly while the child starts.
        let mut owner = None;
        for _ in 0..20 {
            owner = busy_port_owner(&pty.path);
            if owner.is_some() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let _ = child.kill();
        let _ = child.wait();
        let owner = owner.expect("owner found");
        assert_eq!(owner.name, "sleep");
        assert_eq!(owner.pid, child.id());
    }

    #[test]
    fn missing_port_keeps_its_open_error() {
        let err = SerialPortLock::acquire("/dev/termihub-no-such-port-7109").expect_err("missing");
        assert_eq!(err.kind(), std::io::ErrorKind::NotFound);
    }
}

#[cfg(unix)]
pub(crate) use pty::open_pty;

/// The full open path on a pty: a second session on the same port is refused
/// as busy, and the port is free again once the first session lets it go.
#[cfg(unix)]
mod open_exclusive {
    use crate::config::SerialConfig;
    use crate::errors::{ConnectFailureKind, SessionError};
    use crate::session::serial::{open_serial_port, parse_serial_config};

    fn config(path: &str) -> crate::session::serial::ParsedSerialConfig {
        parse_serial_config(&SerialConfig {
            port: path.to_string(),
            baud_rate: 9600,
            ..SerialConfig::default()
        })
        .expect("valid config")
    }

    #[tokio::test]
    async fn second_open_of_a_port_is_busy() {
        let pty = super::open_pty();
        let cfg = config(&pty.path);
        let first = open_serial_port(&cfg).expect("first open");
        let err = open_serial_port(&cfg).expect_err("second open must be refused");
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::Busy),
            "{err:?}"
        );
        assert!(matches!(err, SessionError::Classified { .. }));
        drop(first);
        let again = open_serial_port(&cfg).expect("open after the first closed");
        drop(again);
    }
}

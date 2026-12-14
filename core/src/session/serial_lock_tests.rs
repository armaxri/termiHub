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

    /// #7509: the lock reads the tty's queues, which the serial first-bytes
    /// trace logs after a write: bytes the device sent and nobody read yet
    /// show as unread.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn the_lock_reads_the_ttys_queue_depths() {
        use std::io::Write;
        use std::os::fd::AsRawFd;

        let pty = open_pty();
        let lock = SerialPortLock::acquire(&pty.path).expect("lock");
        // Raw mode, so bytes are readable at once (no line buffering).
        // SAFETY: `termios` is plain data; the lock's fd is an open tty.
        unsafe {
            let mut termios: libc::termios = std::mem::zeroed();
            assert_eq!(libc::tcgetattr(lock.fd.as_raw_fd(), &mut termios), 0);
            libc::cfmakeraw(&mut termios);
            assert_eq!(
                libc::tcsetattr(lock.fd.as_raw_fd(), libc::TCSANOW, &termios),
                0
            );
        }
        assert_eq!(
            lock.queue_depths().map(|q| q.unread),
            Some(0),
            "nothing received yet"
        );
        let mut master = std::fs::File::from(pty._master.try_clone().expect("clone master"));
        master.write_all(b"abc").expect("device sends");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while lock.queue_depths().map(|q| q.unread) != Some(3) {
            assert!(
                std::time::Instant::now() < deadline,
                "unread never reached 3: {:?}",
                lock.queue_depths()
            );
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }

    /// Put the lock's tty in raw mode, so bytes pass at once (no line buffering).
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    fn make_raw(lock: &SerialPortLock) {
        use std::os::fd::AsRawFd;
        // SAFETY: `termios` is plain data; the lock's fd is an open tty.
        unsafe {
            let mut termios: libc::termios = std::mem::zeroed();
            assert_eq!(libc::tcgetattr(lock.fd.as_raw_fd(), &mut termios), 0);
            libc::cfmakeraw(&mut termios);
            assert_eq!(
                libc::tcsetattr(lock.fd.as_raw_fd(), libc::TCSANOW, &termios),
                0
            );
        }
    }

    /// #7509: the reopen flush discards the tty's *output* queue and keeps
    /// what the device sent. (serial2-tokio 0.1.27's `discard_output_buffer`
    /// flushes the input queue instead, which left the FTDI loss in place.)
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn discarding_output_keeps_the_unread_input() {
        use std::io::Write;

        let pty = open_pty();
        let lock = SerialPortLock::acquire(&pty.path).expect("lock");
        make_raw(&lock);
        let mut master = std::fs::File::from(pty._master.try_clone().expect("clone master"));
        master.write_all(b"abc").expect("device sends");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while lock.queue_depths().map(|q| q.unread) != Some(3) {
            assert!(std::time::Instant::now() < deadline, "input never arrived");
            std::thread::sleep(std::time::Duration::from_millis(10));
        }

        lock.discard_output().expect("TCOFLUSH");

        assert_eq!(
            lock.queue_depths().map(|q| q.unread),
            Some(3),
            "the output flush must not discard received bytes"
        );
    }

    /// #7509: the reopen flush discards bytes queued for the device.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn discarding_output_drops_what_was_queued_for_the_device() {
        use std::io::{Read, Write};
        use std::os::fd::AsRawFd;

        let pty = open_pty();
        let lock = SerialPortLock::acquire(&pty.path).expect("lock");
        make_raw(&lock);
        let mut port = std::fs::File::from(lock.fd.try_clone().expect("clone port fd"));
        port.write_all(b"stale").expect("queue output");

        lock.discard_output().expect("TCOFLUSH");
        port.write_all(b"fresh").expect("write after the flush");

        let mut master = std::fs::File::from(pty._master.try_clone().expect("clone master"));
        // SAFETY: the master fd is open; F_SETFL takes an int flag set.
        unsafe {
            let flags = libc::fcntl(master.as_raw_fd(), libc::F_GETFL);
            libc::fcntl(master.as_raw_fd(), libc::F_SETFL, flags | libc::O_NONBLOCK);
        }
        let mut got = Vec::new();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !got.ends_with(b"fresh") {
            assert!(std::time::Instant::now() < deadline, "got {got:?}");
            let mut buf = [0u8; 64];
            match master.read(&mut buf) {
                Ok(n) => got.extend_from_slice(&buf[..n]),
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(std::time::Duration::from_millis(10))
                }
                Err(e) => panic!("read master: {e}"),
            }
        }
        assert_eq!(got, b"fresh", "the stale bytes must be flushed");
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

/// Background services that open newly plugged serial ports on their own
/// (#7440): the `/proc` scan that notices one is running, and the udev flag
/// that tells ModemManager to leave a port alone.
mod port_probers {
    use super::*;

    #[test]
    fn modem_manager_is_a_known_prober() {
        assert!(is_port_prober("ModemManager"));
        assert!(is_port_prober("brltty"));
        assert!(!is_port_prober("minicom"));
    }

    /// The `/proc` scan, on a fake `/proc` (the scan is built on Unix only).
    #[cfg(unix)]
    mod proc_scan {
        use super::*;
        use std::path::Path;
        use std::time::{Duration, Instant};

        fn fake_comm(root: &Path, pid: u32, comm: &str) {
            let dir = root.join(pid.to_string());
            std::fs::create_dir_all(&dir).expect("pid dir");
            std::fs::write(dir.join("comm"), format!("{comm}\n")).expect("comm");
        }

        fn later() -> Instant {
            Instant::now() + Duration::from_secs(5)
        }

        #[test]
        fn finds_a_running_modem_manager() {
            let root = tempfile::tempdir().expect("tempdir");
            fake_comm(root.path(), 12, "systemd");
            fake_comm(root.path(), 812, "ModemManager");
            std::fs::create_dir_all(root.path().join("self")).expect("non-numeric entry");
            assert_eq!(
                find_prober_in_proc(root.path(), later()),
                Some("ModemManager".to_string())
            );
        }

        #[test]
        fn no_prober_when_none_runs() {
            let root = tempfile::tempdir().expect("tempdir");
            fake_comm(root.path(), 12, "systemd");
            fake_comm(root.path(), 40, "minicom");
            assert_eq!(find_prober_in_proc(root.path(), later()), None);
        }

        #[test]
        fn prober_scan_stops_at_the_deadline() {
            let root = tempfile::tempdir().expect("tempdir");
            fake_comm(root.path(), 812, "ModemManager");
            assert_eq!(find_prober_in_proc(root.path(), Instant::now()), None);
        }
    }

    /// A host with or without ModemManager, and with or without the udev
    /// ignore flag on the ports it lists.
    struct FakeHost {
        modem_manager: bool,
        ignored: &'static [&'static str],
    }

    impl PortProberHost for FakeHost {
        fn modem_manager_running(&self) -> bool {
            self.modem_manager
        }
        fn modem_manager_ignores(&self, path: &str) -> bool {
            self.ignored.contains(&path)
        }
    }

    /// ModemManager runs and udev does not tell it to ignore the port: the
    /// open reports the advisory the tab shows (#7497).
    #[test]
    fn advisory_when_modem_manager_runs_without_the_ignore_flag() {
        let host = FakeHost {
            modem_manager: true,
            ignored: &["/dev/ttyUSB1"],
        };
        assert_eq!(
            port_prober_advisory("/dev/ttyUSB0", &host),
            Some(crate::connection::SerialPortAdvisory {
                port: "/dev/ttyUSB0".into(),
                prober: "ModemManager".into(),
            })
        );
    }

    #[test]
    fn no_advisory_when_udev_tells_modem_manager_to_ignore_the_port() {
        let host = FakeHost {
            modem_manager: true,
            ignored: &["/dev/ttyUSB0"],
        };
        assert_eq!(port_prober_advisory("/dev/ttyUSB0", &host), None);
    }

    #[test]
    fn no_advisory_when_modem_manager_does_not_run() {
        let host = FakeHost {
            modem_manager: false,
            ignored: &[],
        };
        assert_eq!(port_prober_advisory("/dev/ttyUSB0", &host), None);
    }

    /// The `/proc` scan for ModemManager finds it behind another prober.
    #[cfg(unix)]
    #[test]
    fn comm_scan_finds_modem_manager_behind_brltty() {
        let root = tempfile::tempdir().expect("tempdir");
        for (pid, comm) in [(7u32, "brltty"), (812, "ModemManager")] {
            let dir = root.path().join(pid.to_string());
            std::fs::create_dir_all(&dir).expect("pid dir");
            std::fs::write(dir.join("comm"), format!("{comm}\n")).expect("comm");
        }
        let later = std::time::Instant::now() + std::time::Duration::from_secs(5);
        assert_eq!(
            find_comm_in_proc(root.path(), later, |n| n == MODEM_MANAGER),
            Some("ModemManager".to_string())
        );
    }

    #[test]
    fn udev_flag_tells_modem_manager_to_ignore_the_port() {
        assert!(udev_data_ignores_modem_manager(
            "S:serial/by-id/usb-FTDI\nE:ID_MM_CANDIDATE=1\nE:ID_MM_DEVICE_IGNORE=1\n"
        ));
        assert!(!udev_data_ignores_modem_manager(
            "E:ID_MM_CANDIDATE=1\nE:ID_VENDOR=FTDI\n"
        ));
        assert!(!udev_data_ignores_modem_manager(
            "E:ID_MM_DEVICE_IGNORE=0\n"
        ));
        assert!(!udev_data_ignores_modem_manager(""));
    }

    #[test]
    fn device_numbers_decode_like_glibc() {
        // /dev/ttyUSB0 is char 188:0, /dev/ttyACM1 is 166:1.
        assert_eq!(linux_dev_major_minor(0xbc00), (188, 0));
        assert_eq!(linux_dev_major_minor(0xa601), (166, 1));
        // A large minor spills into the high bits.
        assert_eq!(linux_dev_major_minor(0x0010_0bc05), (188, 0x1005));
    }
}

/// The full open path against a program that takes no advisory lock, as
/// ModemManager does (#7440). Linux only: XNU's pty driver checks `TS_XCLUDE`
/// the other way round, so a macOS pty cannot show `TIOCEXCL` working.
#[cfg(target_os = "linux")]
mod open_against_other_programs {
    use crate::config::SerialConfig;
    use crate::errors::ConnectFailureKind;
    use crate::session::serial::{open_serial_port, parse_serial_config};
    use std::os::fd::AsRawFd;

    fn config(path: &str) -> crate::session::serial::ParsedSerialConfig {
        parse_serial_config(&SerialConfig {
            port: path.to_string(),
            baud_rate: 9600,
            ..SerialConfig::default()
        })
        .expect("valid config")
    }

    fn is_root() -> bool {
        // SAFETY: geteuid has no preconditions.
        unsafe { libc::geteuid() == 0 }
    }

    fn plain_open(path: &str) -> std::io::Result<std::fs::File> {
        std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
    }

    /// While termiHub holds the port, a program that just opens the tty (no
    /// `flock`) is refused with `EBUSY`.
    #[tokio::test]
    async fn open_port_refuses_a_plain_open_by_another_program() {
        if is_root() {
            // Root is exempt from TIOCEXCL on Linux.
            return;
        }
        let pty = super::open_pty();
        let held = open_serial_port(&config(&pty.path)).expect("open");
        let err = plain_open(&pty.path).expect_err("a second open must be refused");
        assert_eq!(err.raw_os_error(), Some(libc::EBUSY), "{err}");
        drop(held);
        plain_open(&pty.path).expect("plain open after termiHub let go");
    }

    /// A port another program opened exclusively (as ModemManager does while
    /// it probes) fails as busy, with a message that names the cause.
    #[tokio::test]
    async fn port_held_exclusively_by_another_program_is_busy() {
        if is_root() {
            return;
        }
        let pty = super::open_pty();
        let other = plain_open(&pty.path).expect("other program opens the port");
        // SAFETY: `other` is open for the whole call; TIOCEXCL takes no argument.
        assert_eq!(
            unsafe { libc::ioctl(other.as_raw_fd(), libc::TIOCEXCL as _) },
            0
        );
        let err = open_serial_port(&config(&pty.path)).expect_err("busy");
        assert_eq!(err.connect_failure_kind(), Some(ConnectFailureKind::Busy));
        let msg = err.to_string();
        assert!(msg.contains(&pty.path), "{msg}");
        assert!(msg.contains("in use"), "{msg}");
        drop(other);
    }
}

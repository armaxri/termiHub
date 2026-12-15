//! Pseudo-filesystem roots and special files (#7679).
//!
//! The host opens files for a plugin outside the OS sandbox, so a declared
//! root on `/proc`, `/sys` or `/dev` would hand the plugin the host's own
//! memory (`/proc/self/mem`) and descriptors (`/dev/fd/N`). A FIFO inside a
//! declared folder would block a bridge worker forever. These tests pin the
//! refusals at each layer: manifest validation, the load-time check, the
//! run-time scope check, and the anchored open.

#[cfg(unix)]
use std::path::Path;

#[cfg(unix)]
use super::anchored_fs::AnchoredError;
use super::anchored_fs::{self, WriteMode};
use super::security::{check_declared_filesystem_path, PermissionError, PermissionSet};
use super::{PluginExtensions, PluginPermission};

/// The checks [`super::PluginHost::load`] runs on a manifest's filesystem
/// roots before any library is opened.
fn load_check(paths: &[&str]) -> Result<(), PermissionError> {
    let declared: Vec<String> = paths.iter().map(|p| (*p).to_owned()).collect();
    let permissions = PermissionSet::from_parts([PluginPermission::Filesystem], &declared);
    permissions.check_consistency(&PluginExtensions::default())?;
    permissions.check_protected_folders(None, &[])
}

const PSEUDO_ROOTS: &[&str] = &[
    "/proc",
    "/proc/",
    "/proc/self",
    "/proc/self/mem",
    "/proc/1/environ",
    "/sys",
    "/sys/kernel",
    "/dev",
    "/dev/",
    "/dev/fd",
    "/dev/fd/3",
    "/dev/shm/app",
    "/dev/pts",
    // macOS (and Windows) folders are case-insensitive.
    "/PROC/self",
    "/Dev/fd",
    "/SYS",
];

#[test]
fn a_pseudo_filesystem_root_fails_manifest_validation() {
    for path in PSEUDO_ROOTS {
        assert!(
            check_declared_filesystem_path(path).is_err(),
            "{path:?} must be refused"
        );
    }
    // Windows device namespaces reach devices and other volumes directly.
    for path in [
        r"\\.\PhysicalDrive0",
        r"\\.\pipe\x",
        r"\\?\GLOBALROOT\Device\HarddiskVolumeShadowCopy1\x",
        "//?/GLOBALROOT/Device/x",
        "//./COM1",
    ] {
        assert!(
            check_declared_filesystem_path(path).is_err(),
            "{path:?} must be refused"
        );
    }
    // Ordinary folders whose names merely start like one stay valid.
    for ok in [
        "/devices",
        "/procedures/x",
        "/system",
        "/var/dev",
        "/home/me/proc",
        "/srv/sys/app",
        r"C:\dev",
        r"C:\proc\x",
    ] {
        assert_eq!(check_declared_filesystem_path(ok), Ok(()), "{ok:?}");
    }
}

#[test]
fn a_pseudo_filesystem_root_never_loads() {
    for path in PSEUDO_ROOTS {
        assert!(load_check(&[path]).is_err(), "{path:?} must not load");
    }
}

/// A `//proc/…` entry passes validation as a Windows network path. On a Unix
/// host it is in another OS's form and grants nothing, so it never reaches
/// `/proc/…` (#7688; before, it collapsed onto `/proc/…` and failed the load).
#[cfg(unix)]
#[test]
fn a_network_form_entry_naming_a_pseudo_root_grants_nothing() {
    for (entry, target) in [
        ("//proc/self/x", "/proc/self/x"),
        ("//dev/fd/x", "/dev/fd/x"),
        ("//sys/kernel/x", "/sys/kernel/x"),
    ] {
        let permissions =
            PermissionSet::from_parts([PluginPermission::Filesystem], &[entry.to_owned()]);
        assert!(permissions.filesystem().roots().is_empty(), "{entry:?}");
        assert!(
            permissions.check_path(Path::new(target)).is_err(),
            "{entry:?} must not grant {target:?}"
        );
    }
}

/// A root that is a symlink to a pseudo-filesystem (or into one) is judged by
/// where it leads, not by its own name.
#[cfg(unix)]
#[test]
fn a_symlink_to_a_pseudo_root_never_loads() {
    let tmp = tempfile::TempDir::new().unwrap();
    let mut targets = vec!["/dev", "/dev/fd"];
    if Path::new("/proc/self").exists() {
        targets.extend(["/proc", "/proc/self"]);
    }
    if Path::new("/sys/kernel").exists() {
        targets.push("/sys");
    }
    for (i, target) in targets.iter().enumerate() {
        let link = tmp.path().join(format!("link{i}"));
        std::os::unix::fs::symlink(target, &link).unwrap();
        let declared = link.to_str().unwrap().to_owned();
        assert!(
            matches!(
                load_check(&[&declared]),
                Err(PermissionError::OverBroadFilesystemPath { .. })
            ),
            "{declared} -> {target} must not load"
        );
        // A folder declared below the link leads into the pseudo root too.
        let below = link.join("x");
        assert!(
            matches!(
                load_check(&[below.to_str().unwrap()]),
                Err(PermissionError::OverBroadFilesystemPath { .. })
            ),
            "{} -> {target}/x must not load",
            below.display()
        );
    }
}

/// A root that did not exist at load and is later created as a symlink to a
/// pseudo-filesystem grants nothing there at run time.
#[cfg(unix)]
#[test]
fn a_root_turned_into_a_pseudo_root_after_load_grants_nothing() {
    let tmp = tempfile::TempDir::new().unwrap();
    let root = tmp.path().join("later");
    let declared = root.to_str().unwrap().to_owned();
    let permissions = PermissionSet::from_parts(
        [PluginPermission::Filesystem],
        std::slice::from_ref(&declared),
    );
    assert!(load_check(&[&declared]).is_ok(), "a missing root loads");

    std::os::unix::fs::symlink("/dev", &root).unwrap();
    assert!(
        permissions.check_path(&root.join("null")).is_err(),
        "the plugin must not reach /dev/null through a swapped-in root"
    );
    assert!(permissions.check_path(&root).is_err());
}

/// Run `open` on a worker thread and require it to return within a few
/// seconds. A FIFO without a peer blocks a plain `open` forever; if that
/// happens the FIFO is opened from the other side so the worker can finish.
#[cfg(unix)]
fn returns_promptly<T: Send + 'static>(
    fifo: &Path,
    open: impl FnOnce() -> Result<T, AnchoredError> + Send + 'static,
) -> Result<T, AnchoredError> {
    let (tx, rx) = std::sync::mpsc::channel();
    let worker = std::thread::spawn(move || {
        let _ = tx.send(open());
    });
    match rx.recv_timeout(std::time::Duration::from_secs(5)) {
        Ok(result) => {
            worker.join().unwrap();
            result
        }
        Err(_) => {
            // Unblock the stuck open: a peer on the other end lets it finish.
            use std::os::unix::fs::OpenOptionsExt;
            let _peer = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .custom_flags(libc::O_NONBLOCK)
                .open(fifo);
            panic!("opening the FIFO blocked the bridge worker");
        }
    }
}

#[cfg(unix)]
fn mkfifo(path: &Path) {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(path.as_os_str().as_bytes()).unwrap();
    // SAFETY: `c` is a NUL-terminated path that outlives the call.
    let rc = unsafe { libc::mkfifo(c.as_ptr(), 0o600) };
    assert_eq!(rc, 0, "mkfifo {}", path.display());
}

/// A FIFO inside a declared folder is refused promptly, for reading and for
/// every write mode, instead of blocking the worker until a peer appears.
#[cfg(unix)]
#[test]
fn a_fifo_in_scope_is_refused_without_blocking() {
    let tmp = tempfile::TempDir::new().unwrap();
    let root = std::fs::canonicalize(tmp.path()).unwrap();
    let fifo = root.join("fifo");
    mkfifo(&fifo);

    let (r, f) = (root.clone(), fifo.clone());
    assert!(
        returns_promptly(&fifo, move || anchored_fs::open_read(&r, &f)).is_err(),
        "reading a FIFO must be refused"
    );
    for mode in [WriteMode::Truncate, WriteMode::Append] {
        let (r, f) = (root.clone(), fifo.clone());
        assert!(
            returns_promptly(&fifo, move || anchored_fs::open_write(&r, &f, mode)).is_err(),
            "writing a FIFO ({mode:?}) must be refused"
        );
    }
}

/// A FIFO opened from the other end first (so the open itself would not
/// block) is still refused: only regular files and directories are served.
#[cfg(unix)]
#[test]
fn a_fifo_with_a_peer_is_still_refused() {
    use std::os::unix::fs::OpenOptionsExt;
    let tmp = tempfile::TempDir::new().unwrap();
    let root = std::fs::canonicalize(tmp.path()).unwrap();
    let fifo = root.join("fifo");
    mkfifo(&fifo);
    let _peer = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(&fifo)
        .unwrap();
    let (r, f) = (root.clone(), fifo.clone());
    assert!(returns_promptly(&fifo, move || anchored_fs::open_read(&r, &f)).is_err());
}

/// A device file is never opened for a plugin, even under a root that
/// contains it (the anchored open is checked on its own here, without the
/// scope check that refuses `/dev` as a root).
#[cfg(unix)]
#[test]
fn a_device_file_is_refused() {
    let dev = Path::new("/dev");
    let null = Path::new("/dev/null");
    assert!(anchored_fs::open_read(dev, null).is_err());
    for mode in [WriteMode::Truncate, WriteMode::Append] {
        assert!(
            anchored_fs::open_write(dev, null, mode).is_err(),
            "{mode:?}"
        );
    }
}

/// macOS `/dev/fd/N` duplicates the opening process's descriptor N: the host
/// must never open it for a plugin.
#[cfg(target_os = "macos")]
#[test]
fn a_host_descriptor_under_dev_fd_is_refused() {
    let dev = Path::new("/dev");
    for n in ["0", "1", "2"] {
        let path = dev.join("fd").join(n);
        assert!(
            anchored_fs::open_read(dev, &path).is_err(),
            "{} must be refused",
            path.display()
        );
    }
}

/// Linux `/proc/self/mem` is a regular file by type; it is refused because it
/// lies on procfs, even under a root that contains it.
#[cfg(target_os = "linux")]
#[test]
fn host_memory_under_proc_is_refused() {
    let proc_root = Path::new("/proc");
    for leaf in ["self/mem", "self/environ", "self/maps"] {
        let path = std::fs::canonicalize(proc_root.join(leaf)).unwrap();
        assert!(
            anchored_fs::open_read(proc_root, &path).is_err(),
            "{} must be refused",
            path.display()
        );
    }
}

/// Regular files and directories keep working.
#[test]
fn regular_files_and_directories_still_open() {
    let tmp = tempfile::TempDir::new().unwrap();
    let root = std::fs::canonicalize(tmp.path()).unwrap();
    std::fs::create_dir(root.join("sub")).unwrap();
    let file = root.join("sub").join("data.txt");
    std::fs::write(&file, b"ok").unwrap();
    let mut read = anchored_fs::open_read(&root, &file).unwrap();
    let mut buf = String::new();
    std::io::Read::read_to_string(&mut read, &mut buf).unwrap();
    assert_eq!(buf, "ok");
    std::io::Write::write_all(
        &mut anchored_fs::open_write(&root, &file, WriteMode::Append).unwrap(),
        b"!",
    )
    .unwrap();
    assert_eq!(std::fs::read(&file).unwrap(), b"ok!");
    assert!(anchored_fs::list_dir(&root, &root.join("sub")).is_ok());
}

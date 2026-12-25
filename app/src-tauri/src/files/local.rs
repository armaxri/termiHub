use crate::utils::errors::TerminalError;
use termihub_core::errors::FileErrorKind;
use termihub_core::files::FileEntry;
use termihub_core::util::quote_name::quote_name;

/// The filesystem path `path` stands for: a raw address (#7824, #7842) of a
/// path that is not valid UTF-8 decoded, any other path as it is.
fn fs_path(path: &str) -> Result<std::path::PathBuf, TerminalError> {
    termihub_core::files::raw_path::fs_path(path).map_err(TerminalError::Io)
}

/// The backend label a failed local listing names in the log.
const LIST_BACKEND: &str = "File browser";

/// List directory contents, filtering out `.` and `..`.
///
/// Delegates to `termihub_core::files::local::list_dir_sync()` which also
/// sorts results (directories first, then by name case-insensitively).
///
/// A failure is typed by its cause (#8804) — `permission_denied`,
/// `not_found`, … — with the OS words as the message, so the file browser
/// words it the same way as a remote listing.
pub fn list_dir(path: &str) -> Result<Vec<FileEntry>, TerminalError> {
    termihub_core::files::local::list_dir_sync(path).map_err(|err| TerminalError::FileOperation {
        backend: LIST_BACKEND,
        kind: FileErrorKind::from_io(err.kind()),
        message: err.to_string(),
    })
}

/// Create a directory.
///
/// Delegates to `termihub_core::files::local::mkdir_sync()` — `create_dir` (a
/// single directory, no parents), so an existing name or missing parent surfaces
/// an error, which the "New Folder" UI relies on.
pub fn mkdir(path: &str) -> Result<(), TerminalError> {
    termihub_core::files::local::mkdir_sync(path)?;
    Ok(())
}

/// Delete a file or directory.
///
/// Delegates to `termihub_core::files::local::delete_sync()`; the `is_directory`
/// flag selects `remove_dir_all` vs `remove_file`.
pub fn delete(path: &str, is_directory: bool) -> Result<(), TerminalError> {
    termihub_core::files::local::delete_sync(path, is_directory)?;
    Ok(())
}

/// The log label of a failed move to the Trash.
const TRASH_BACKEND: &str = "Trash";

/// Move a file or folder to the operating system's Trash / Recycle Bin (#8802):
/// the local file browser's Delete, which can be undone from the Trash.
///
/// Fails with a typed `not_found` when nothing is at `path`, and with a typed
/// `not_supported` when the Trash cannot take it (a network mount, a volume
/// without a Trash, a root folder): the file browser then offers a permanent
/// delete instead and says why.
pub fn move_to_trash(path: &str) -> Result<(), TerminalError> {
    move_to_trash_with(path, |p| trash::delete(p))
}

/// [`move_to_trash`] through `trasher`, the call that moves the item, so tests
/// never touch the real Trash.
pub(crate) fn move_to_trash_with(
    path: &str,
    trasher: impl FnOnce(&std::path::Path) -> Result<(), trash::Error>,
) -> Result<(), TerminalError> {
    let target = fs_path(path)?;
    if let Err(err) = std::fs::symlink_metadata(&target) {
        let kind = if err.kind() == std::io::ErrorKind::NotFound {
            FileErrorKind::NotFound
        } else {
            FileErrorKind::PermissionDenied
        };
        return Err(TerminalError::FileOperation {
            backend: TRASH_BACKEND,
            kind,
            message: format!("{}: {err}", quote_name(path)),
        });
    }
    trasher(&target).map_err(|err| TerminalError::FileOperation {
        backend: TRASH_BACKEND,
        kind: FileErrorKind::NotSupported,
        message: trash_failure_reason(&err),
    })
}

/// Why the Trash refused an item, in words the file browser can show.
fn trash_failure_reason(err: &trash::Error) -> String {
    match err {
        trash::Error::TargetedRoot => "A root folder can't go to the Trash.".to_string(),
        other => format!("The Trash isn't available here ({other})."),
    }
}

/// Rename a file or directory.
///
/// With `overwrite` it delegates to `termihub_core::files::local::rename_sync()`,
/// which silently replaces an existing `new_path`. Without it, it delegates to
/// `rename_no_replace_sync()` and fails when `new_path` already exists, so a
/// file-browser rename the user did not confirm as a replacement can never
/// clobber an entry that appeared after its exists-check (#5157).
pub fn rename(old_path: &str, new_path: &str, overwrite: bool) -> Result<(), TerminalError> {
    if overwrite {
        termihub_core::files::local::rename_sync(old_path, new_path)?;
    } else {
        termihub_core::files::local::rename_no_replace_sync(old_path, new_path)?;
    }
    Ok(())
}

/// Change the permission bits (chmod) of a local file or directory.
///
/// `mode` is the low 12 bits of a Unix mode (e.g. `0o755`); higher (file-type)
/// bits are masked off. Unix only — on other platforms there is no `rwx`
/// permission model, so it returns an unsupported error.
#[cfg(unix)]
pub fn set_permissions(path: &str, mode: u32) -> Result<(), TerminalError> {
    termihub_core::files::local::set_permissions_sync(path, mode)?;
    Ok(())
}

/// Non-Unix stub: no `rwx` permission model to change.
#[cfg(not(unix))]
pub fn set_permissions(_path: &str, _mode: u32) -> Result<(), TerminalError> {
    Err(TerminalError::EditorError(
        "Changing permissions is not supported on this platform".to_string(),
    ))
}

/// The ids to chown to: a typed `user`/`group` name resolved on this host
/// (#8318), else the given id. `None` leaves that side unchanged. An unknown
/// name is an error that names it, so nothing changes.
pub fn resolve_owner(
    uid: Option<u32>,
    gid: Option<u32>,
    user: Option<&str>,
    group: Option<&str>,
) -> Result<(Option<u32>, Option<u32>), TerminalError> {
    use termihub_core::files::owner::{group_id, user_id};
    let uid = match user {
        Some(name) => Some(user_id(name).ok_or_else(|| {
            TerminalError::EditorError(format!(
                "There is no user named {name} on this computer",
                name = quote_name(&name)
            ))
        })?),
        None => uid,
    };
    let gid = match group {
        Some(name) => Some(group_id(name).ok_or_else(|| {
            TerminalError::EditorError(format!(
                "There is no group named {name} on this computer",
                name = quote_name(&name)
            ))
        })?),
        None => gid,
    };
    Ok((uid, gid))
}

/// Change the owner (`uid`) and/or group (`gid`) of a local file or directory.
///
/// A `None` id leaves that side unchanged. Unix only — other platforms have no
/// numeric-owner model, so it returns an unsupported error.
#[cfg(unix)]
pub fn set_owner(path: &str, uid: Option<u32>, gid: Option<u32>) -> Result<(), TerminalError> {
    termihub_core::files::local::set_owner_sync(path, uid, gid)?;
    Ok(())
}

/// Non-Unix stub: no numeric-owner model to change.
#[cfg(not(unix))]
pub fn set_owner(_path: &str, _uid: Option<u32>, _gid: Option<u32>) -> Result<(), TerminalError> {
    Err(TerminalError::EditorError(
        "Changing ownership is not supported on this platform".to_string(),
    ))
}

/// Create a symbolic link at `link_path` pointing at `target`.
///
/// Unix only — local symlink creation on other platforms needs elevated
/// privileges and a file-vs-dir choice this op does not carry, so it returns an
/// unsupported error there.
#[cfg(unix)]
pub fn create_symlink(target: &str, link_path: &str) -> Result<(), TerminalError> {
    termihub_core::files::local::create_symlink_sync(target, link_path)?;
    Ok(())
}

/// Non-Unix stub: local symlink creation is not supported.
#[cfg(not(unix))]
pub fn create_symlink(_target: &str, _link_path: &str) -> Result<(), TerminalError> {
    Err(TerminalError::EditorError(
        "Creating symlinks is not supported on this platform".to_string(),
    ))
}

/// Copy a file or directory to a new location.
///
/// Delegates to `termihub_core::files::local::copy_sync()`, the single home for
/// the recursive local copy: files use `std::fs::copy` (creating
/// missing parent directories), directories are copied recursively with nested
/// symlinks recreated verbatim.
pub fn copy_file(src: &str, dest: &str, is_directory: bool) -> Result<(), TerminalError> {
    termihub_core::files::local::copy_sync(src, dest, is_directory)?;
    Ok(())
}

/// Return the current user's home directory.
pub fn home_dir() -> Result<String, TerminalError> {
    use termihub_core::config::home_directory;
    use termihub_core::files::utils::normalize_platform_path;
    home_directory()
        .map(|p| normalize_platform_path(&p.to_string_lossy()))
        .ok_or_else(|| {
            TerminalError::Io(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "home directory not found (HOME / USERPROFILE not set)",
            ))
        })
}

/// Read a file's contents as a UTF-8 string.
///
/// A file that is not UTF-8 text (a binary file, or text in another encoding)
/// fails with a plain sentence instead of the raw io text "stream did not
/// contain valid UTF-8" (#8661). The editor reads bytes instead
/// ([`read_file_bytes`]) and decides itself; this is for the callers that want
/// text only.
pub fn read_file_content(path: &str) -> Result<String, TerminalError> {
    std::fs::read_to_string(fs_path(path)?).map_err(|err| match err.kind() {
        std::io::ErrorKind::InvalidData => TerminalError::EditorError(
            "This file isn't UTF-8 text. It may be a binary file or use another encoding."
                .to_string(),
        ),
        _ => TerminalError::Io(err),
    })
}

/// Get metadata (including size) for a single local file or directory.
///
/// Cheap metadata-only lookup used by the editor's large-file guard:
/// the frontend stats before reading so it can warn instead of
/// blindly loading a huge file into Monaco. Mirrors the remote `session_stat`
/// path so both transports share one guard.
pub fn stat(path: &str) -> Result<FileEntry, TerminalError> {
    use termihub_core::errors::FileError;
    termihub_core::files::local::stat_sync(path).map_err(|e| match e {
        FileError::NotFound(p) => TerminalError::NotFound(p),
        other => TerminalError::EditorError(other.to_string()),
    })
}

/// Write a string to a file, creating or overwriting it.
///
/// With `exclusive` the file must not exist yet: it is created atomically
/// (`O_CREAT | O_EXCL`) and an existing file is left untouched with an
/// "already exists" error — the file browser's "New File" (#5157).
pub fn write_file_content(path: &str, content: &str, exclusive: bool) -> Result<(), TerminalError> {
    if exclusive {
        return termihub_core::files::local::create_new_file_sync(path, content.as_bytes())
            .map_err(TerminalError::Io);
    }
    std::fs::write(fs_path(path)?, content).map_err(TerminalError::Io)
}

/// Read a local file's raw bytes (any encoding).
///
/// Backs the byte-based (remote agent) upload leg, which used to read the file
/// in the webview through the fs plugin (#3115).
pub fn read_file_bytes(path: &str) -> Result<Vec<u8>, TerminalError> {
    std::fs::read(fs_path(path)?).map_err(TerminalError::Io)
}

/// Write raw bytes to a local file, creating or overwriting it.
///
/// Backs the byte-based (remote agent) download leg, which used to write the
/// file in the webview through the fs plugin (#3115).
pub fn write_file_bytes(path: &str, bytes: &[u8]) -> Result<(), TerminalError> {
    std::fs::write(fs_path(path)?, bytes).map_err(TerminalError::Io)
}

/// Write raw bytes to a local file that must not exist yet (#7734): it is
/// created atomically (`O_CREAT | O_EXCL`), and an existing file — also one
/// spelled in another case in a folder that does not tell names apart by
/// case — is left untouched with an "already exists" error. The byte-based
/// download leg when the user did not confirm a Replace.
pub fn write_new_file_bytes(path: &str, bytes: &[u8]) -> Result<(), TerminalError> {
    termihub_core::files::local::create_new_file_sync(path, bytes).map_err(TerminalError::Io)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn move_to_trash_hands_the_existing_item_to_the_trash() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notes.txt");
        std::fs::write(&file, "x").unwrap();
        let mut seen = None;
        move_to_trash_with(file.to_str().unwrap(), |p| {
            seen = Some(p.to_path_buf());
            Ok(())
        })
        .unwrap();
        assert_eq!(seen.as_deref(), Some(file.as_path()));
        // The seam did nothing, so the file is untouched.
        assert!(file.exists());
    }

    #[test]
    fn move_to_trash_of_a_missing_item_is_not_found_and_never_calls_the_trash() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("gone.txt");
        let err = move_to_trash_with(missing.to_str().unwrap(), |_| {
            panic!("the trash must not be asked for a missing item")
        })
        .expect_err("missing");
        assert_eq!(err.code(), crate::utils::errors::IpcErrorCode::NotFound);
    }

    #[test]
    fn a_trash_refusal_is_not_supported_and_says_why() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "x").unwrap();
        let err = move_to_trash_with(file.to_str().unwrap(), |_| {
            Err(trash::Error::Unknown {
                description: "no trash on this volume".into(),
            })
        })
        .expect_err("refused");
        assert_eq!(err.code(), crate::utils::errors::IpcErrorCode::NotSupported);
        let message = err.display_message();
        assert!(message.contains("Trash isn't available"), "{message}");
        assert!(message.contains("no trash on this volume"), "{message}");
        assert!(file.exists());
    }

    #[test]
    fn a_root_folder_refusal_reads_as_such() {
        let dir = tempfile::tempdir().unwrap();
        let err = move_to_trash_with(dir.path().to_str().unwrap(), |_| {
            Err(trash::Error::TargetedRoot)
        })
        .expect_err("root");
        assert_eq!(err.code(), crate::utils::errors::IpcErrorCode::NotSupported);
        assert!(err.display_message().contains("root folder"));
    }

    #[test]
    fn rename_without_overwrite_keeps_an_existing_target() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("a.txt");
        let new = dir.path().join("b.txt");
        std::fs::write(&old, "a").unwrap();
        std::fs::write(&new, "b").unwrap();
        let (o, n) = (old.to_str().unwrap(), new.to_str().unwrap());
        assert!(rename(o, n, false).is_err());
        assert_eq!(std::fs::read_to_string(&new).unwrap(), "b");
        // The confirmed replacement goes through.
        rename(o, n, true).unwrap();
        assert!(!old.exists());
        assert_eq!(std::fs::read_to_string(&new).unwrap(), "a");
    }

    #[test]
    fn exclusive_write_refuses_to_truncate_an_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notes.txt");
        let path = file.to_str().unwrap();
        write_file_content(path, "", true).unwrap();
        std::fs::write(&file, "keep").unwrap();
        assert!(write_file_content(path, "", true).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "keep");
        // A plain write still overwrites (the editor's save path).
        write_file_content(path, "new", false).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "new");
    }

    #[test]
    fn a_new_file_write_never_replaces_an_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("data.bin");
        let path = file.to_str().unwrap();
        write_new_file_bytes(path, b"first").unwrap();
        let err = write_new_file_bytes(path, b"second").expect_err("refused");
        assert!(err.to_string().contains("exists"), "{err}");
        assert_eq!(std::fs::read(&file).unwrap(), b"first");
    }

    #[test]
    fn file_bytes_round_trip_exactly() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("blob.bin");
        let path = path.to_str().unwrap();
        let bytes: Vec<u8> = (0..=255u8).chain([0, 0xff, 0x80]).collect();
        write_file_bytes(path, &bytes).unwrap();
        assert_eq!(read_file_bytes(path).unwrap(), bytes);
        // Overwrites rather than appends.
        write_file_bytes(path, b"x").unwrap();
        assert_eq!(read_file_bytes(path).unwrap(), b"x");
    }

    #[test]
    fn read_file_bytes_of_a_missing_file_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("nope.bin");
        assert!(read_file_bytes(missing.to_str().unwrap()).is_err());
    }

    #[test]
    fn list_dir_empty() {
        let dir = tempfile::tempdir().unwrap();
        let entries = list_dir(dir.path().to_str().unwrap()).unwrap();
        assert!(entries.is_empty());
    }

    #[test]
    fn list_dir_of_a_missing_folder_is_a_typed_not_found() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("gone");
        let err = list_dir(missing.to_str().unwrap()).expect_err("missing");
        assert_eq!(err.code(), crate::utils::errors::IpcErrorCode::NotFound);
        // The OS words stay as the message, for the detail line.
        assert!(!err.display_message().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn list_dir_of_an_unreadable_folder_is_a_typed_permission_denied() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let locked = dir.path().join("secret");
        std::fs::create_dir(&locked).unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        let result = list_dir(locked.to_str().unwrap());
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        // Root reads any folder; the refusal can only be checked as a user.
        if let Err(err) = result {
            assert_eq!(
                err.code(),
                crate::utils::errors::IpcErrorCode::PermissionDenied
            );
        }
    }

    #[test]
    fn list_dir_returns_files_with_metadata() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("hello.txt"), "world").unwrap();
        std::fs::create_dir(dir.path().join("subdir")).unwrap();

        let entries = list_dir(dir.path().to_str().unwrap()).unwrap();
        assert_eq!(entries.len(), 2);

        let file_entry = entries.iter().find(|e| e.name == "hello.txt").unwrap();
        assert!(!file_entry.is_directory);
        assert_eq!(file_entry.size, 5);

        let dir_entry = entries.iter().find(|e| e.name == "subdir").unwrap();
        assert!(dir_entry.is_directory);
    }

    #[test]
    fn stat_returns_file_size() {
        // Backs the editor's large-file guard: the
        // frontend stats before reading so it can warn on an oversized file.
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("hello.txt");
        std::fs::write(&file, "world!").unwrap();

        let e = stat(file.to_str().unwrap()).unwrap();
        assert_eq!(e.name, "hello.txt");
        assert!(!e.is_directory);
        assert_eq!(e.size, 6);
    }

    #[test]
    fn stat_missing_path_is_not_found() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("nope.txt");
        let err = stat(missing.to_str().unwrap()).unwrap_err();
        assert!(matches!(err, TerminalError::NotFound(_)));
    }

    #[test]
    fn mkdir_creates_directory() {
        let dir = tempfile::tempdir().unwrap();
        let new_dir = dir.path().join("new_dir");
        mkdir(new_dir.to_str().unwrap()).unwrap();
        assert!(new_dir.is_dir());
    }

    #[test]
    fn delete_removes_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("to_delete.txt");
        std::fs::write(&file, "delete me").unwrap();
        assert!(file.exists());

        delete(file.to_str().unwrap(), false).unwrap();
        assert!(!file.exists());
    }

    #[test]
    fn delete_removes_directory() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join("to_delete_dir");
        std::fs::create_dir(&sub).unwrap();
        std::fs::write(sub.join("inner.txt"), "inner").unwrap();

        delete(sub.to_str().unwrap(), true).unwrap();
        assert!(!sub.exists());
    }

    #[test]
    fn rename_moves_file() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old.txt");
        let new_path = dir.path().join("new.txt");
        std::fs::write(&old, "content").unwrap();

        rename(old.to_str().unwrap(), new_path.to_str().unwrap(), true).unwrap();
        assert!(!old.exists());
        assert!(new_path.exists());
        assert_eq!(std::fs::read_to_string(&new_path).unwrap(), "content");
    }

    #[cfg(unix)]
    #[test]
    fn set_permissions_changes_mode() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("run.sh");
        std::fs::write(&file, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();

        set_permissions(file.to_str().unwrap(), 0o755).unwrap();

        let mode = std::fs::metadata(&file).unwrap().permissions().mode();
        assert_eq!(mode & 0o7777, 0o755);
    }

    #[test]
    fn resolve_owner_keeps_ids_and_refuses_unknown_names() {
        assert_eq!(
            resolve_owner(Some(5), None, None, None).unwrap(),
            (Some(5), None)
        );
        let err = resolve_owner(None, None, Some("termihub-no-such-user-8318"), None).unwrap_err();
        assert!(err.to_string().contains("no user named"), "{err}");
        let err = resolve_owner(None, None, None, Some("termihub-no-such-group-8318")).unwrap_err();
        assert!(err.to_string().contains("no group named"), "{err}");
    }

    #[cfg(unix)]
    #[test]
    fn resolve_owner_looks_up_a_name() {
        // `root` is uid 0 on every Unix this builds on; the name wins over an id.
        assert_eq!(
            resolve_owner(Some(7), Some(8), Some("root"), None).unwrap(),
            (Some(0), Some(8))
        );
    }

    #[cfg(unix)]
    #[test]
    fn set_owner_to_current_ids_is_a_safe_no_op() {
        // chown to the file's *current* owner succeeds without privilege, exercising
        // the desktop wrapper's delegation to the core sync chown without needing
        // root or a `libc` dependency in this crate.
        use std::os::unix::fs::MetadataExt;

        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("owned.txt");
        std::fs::write(&file, "x").unwrap();
        let meta = std::fs::metadata(&file).unwrap();

        set_owner(file.to_str().unwrap(), Some(meta.uid()), Some(meta.gid())).unwrap();
        // A no-op (both None) still succeeds.
        set_owner(file.to_str().unwrap(), None, None).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn create_symlink_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("real.txt");
        std::fs::write(&target, "hi").unwrap();
        let link = dir.path().join("link.txt");

        create_symlink(target.to_str().unwrap(), link.to_str().unwrap()).unwrap();
        assert!(std::fs::symlink_metadata(&link).unwrap().is_symlink());
        assert_eq!(std::fs::read_link(&link).unwrap(), target);
    }

    #[test]
    fn copy_file_delegates_to_core() {
        // Thorough copy edge cases (recursive dirs, nested symlinks, parent-dir
        // creation) are covered once in `core::files::local`; this only smoke
        // -tests the desktop wrapper's delegation.
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("source.txt");
        let dest = dir.path().join("dest.txt");
        std::fs::write(&src, "copy me").unwrap();

        copy_file(src.to_str().unwrap(), dest.to_str().unwrap(), false).unwrap();
        assert_eq!(std::fs::read_to_string(&dest).unwrap(), "copy me");
        // Source should still exist (it's a copy, not move)
        assert!(src.exists());
    }

    #[test]
    fn home_dir_returns_non_empty_absolute_path() {
        let home = home_dir().unwrap();
        assert!(!home.is_empty());
        assert!(std::path::Path::new(&home).is_absolute());
    }

    #[test]
    fn read_write_file_content_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("roundtrip.txt");
        let path = file.to_str().unwrap();

        write_file_content(path, "Hello, World!", false).unwrap();
        let content = read_file_content(path).unwrap();
        assert_eq!(content, "Hello, World!");
    }

    #[test]
    fn read_file_content_of_a_binary_file_is_a_plain_sentence() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("logo.png");
        std::fs::write(&file, [0x89, b'P', b'N', b'G', 0x00, 0xff, 0xfe]).unwrap();
        let err = read_file_content(file.to_str().unwrap()).unwrap_err();
        let text = err.to_string();
        assert!(text.contains("isn't UTF-8 text"), "{text}");
        assert!(!text.contains("stream did not contain"), "{text}");
    }

    #[test]
    fn read_file_bytes_keeps_a_bom_and_mixed_line_endings() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("win.txt");
        let bytes = b"\xef\xbb\xbfa\r\nb\nc".to_vec();
        std::fs::write(&file, &bytes).unwrap();
        assert_eq!(read_file_bytes(file.to_str().unwrap()).unwrap(), bytes);
    }
}

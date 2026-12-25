//! The local file browser's Trash (#8802, #8812): Delete moves an item to the
//! operating system's Trash / Recycle Bin, the result toast offers to put it
//! back (Undo) where this computer's Trash can, and to show the Trash where it
//! can't.
//!
//! Per OS:
//!
//! - **macOS**: the item goes to the Trash through `NSFileManager`, which says
//!   where it landed (the Trash renames an item whose name is taken). Undo
//!   moves it from there back to its old path.
//! - **Windows and Linux / BSD** (freedesktop Trash): the `trash` crate moves
//!   the item and can restore it (`trash::os_limited`). Undo finds the item by
//!   its old path and the time it was moved, and restores it.
//! - Anywhere else nothing can be put back: the toast offers only to show the
//!   Trash.
//!
//! A restore never replaces an item that took the old path in the meantime.

use std::path::{Component, Path, PathBuf};

use crate::utils::errors::TerminalError;
use termihub_core::errors::FileErrorKind;
use termihub_core::util::quote_name::quote_name;

/// The log label of a failed Trash operation.
const TRASH_BACKEND: &str = "Trash";

/// How much earlier than its receipt says an item may have been recorded as
/// deleted and still count as the one moved (clock rounding, a slow move).
// Used where the Trash lists its items (Windows, freedesktop) and in tests.
#[cfg_attr(
    any(target_os = "macos", target_os = "ios", target_os = "android"),
    allow(dead_code)
)]
const DELETED_AT_SLACK_SECS: i64 = 120;

/// What a move to the Trash leaves for an Undo (#8812).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct TrashReceipt {
    /// The item's path before the move, as the file browser addressed it.
    pub path: String,
    /// Where the item is now, where the OS reports it (macOS).
    pub trash_path: Option<String>,
    /// When it was moved, in seconds since the Unix epoch.
    #[cfg_attr(test, ts(type = "number"))]
    pub trashed_at: i64,
    /// Whether this computer's Trash can put the item back (Undo).
    pub restorable: bool,
}

/// The filesystem path `path` stands for (raw addresses decoded, #7824).
fn fs_path(path: &str) -> Result<PathBuf, TerminalError> {
    termihub_core::files::raw_path::fs_path(path).map_err(TerminalError::Io)
}

/// The quoted file name of `path`, for messages.
fn display_name(path: &str) -> String {
    let name = Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string());
    quote_name(&name)
}

fn trash_error(kind: FileErrorKind, message: String) -> TerminalError {
    TerminalError::FileOperation {
        backend: TRASH_BACKEND,
        kind,
        message,
    }
}

/// Seconds since the Unix epoch, now.
fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Move a file or folder to the operating system's Trash / Recycle Bin (#8802)
/// and return what an Undo needs (#8812).
///
/// Fails with a typed `not_found` when nothing is at `path`, and with a typed
/// `not_supported` when the Trash cannot take it (a network mount, a volume
/// without a Trash, a root folder): the file browser then offers a permanent
/// delete instead and says why.
pub fn move_to_trash(path: &str) -> Result<TrashReceipt, TerminalError> {
    move_to_trash_with(path, os_trash, RESTORE_SUPPORTED)
}

/// Whether this OS's Trash can restore an item it was not told the place of.
const RESTORE_SUPPORTED: bool = cfg!(any(
    windows,
    all(
        unix,
        not(target_os = "macos"),
        not(target_os = "ios"),
        not(target_os = "android")
    )
));

/// [`move_to_trash`] through `trasher`, the call that moves the item and may
/// say where it went, so tests never touch the real Trash. `can_restore`: this
/// OS's Trash can put an item back without being told where it went.
pub(crate) fn move_to_trash_with(
    path: &str,
    trasher: impl FnOnce(&Path) -> Result<Option<PathBuf>, trash::Error>,
    can_restore: bool,
) -> Result<TrashReceipt, TerminalError> {
    let target = fs_path(path)?;
    if let Err(err) = std::fs::symlink_metadata(&target) {
        let kind = if err.kind() == std::io::ErrorKind::NotFound {
            FileErrorKind::NotFound
        } else {
            FileErrorKind::PermissionDenied
        };
        return Err(trash_error(kind, format!("{}: {err}", quote_name(path))));
    }
    let trashed_at = now_secs();
    let landed = trasher(&target)
        .map_err(|err| trash_error(FileErrorKind::NotSupported, trash_failure_reason(&err)))?;
    let trash_path = landed.map(|p| p.to_string_lossy().into_owned());
    Ok(TrashReceipt {
        path: path.to_string(),
        restorable: trash_path.is_some() || can_restore,
        trash_path,
        trashed_at,
    })
}

/// Why the Trash refused an item, in words the file browser can show.
fn trash_failure_reason(err: &trash::Error) -> String {
    match err {
        trash::Error::TargetedRoot => "A root folder can't go to the Trash.".to_string(),
        other => format!("The Trash isn't available here ({other})."),
    }
}

/// macOS: move through `NSFileManager`, which reports where the item landed.
#[cfg(target_os = "macos")]
fn os_trash(path: &Path) -> Result<Option<PathBuf>, trash::Error> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};

    let text = path.to_str().ok_or_else(|| trash::Error::Unknown {
        description: format!("{path:?} is not valid UTF-8"),
    })?;
    let url = NSURL::fileURLWithPath(&NSString::from_str(text));
    let mut landed = None;
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, Some(&mut landed))
        .map_err(|err| trash::Error::Unknown {
            description: err.localizedDescription().to_string(),
        })?;
    Ok(landed
        .and_then(|url| url.path())
        .map(|p| PathBuf::from(p.to_string())))
}

/// Elsewhere: the `trash` crate moves it; where it went is looked up on restore.
#[cfg(not(target_os = "macos"))]
fn os_trash(path: &Path) -> Result<Option<PathBuf>, trash::Error> {
    trash::delete(path).map(|()| None)
}

/// Put the item `receipt` describes back where it was (#8812).
///
/// Fails with a typed `not_found` when the item is no longer in the Trash, with
/// `already_exists` when something else has its old path now, and with
/// `not_supported` where this computer's Trash cannot restore.
pub fn restore_from_trash(receipt: &TrashReceipt) -> Result<(), TerminalError> {
    if let Some(trash_path) = &receipt.trash_path {
        return restore_moved(trash_path, &receipt.path);
    }
    restore_listed_os(receipt)
}

#[cfg(any(
    windows,
    all(
        unix,
        not(target_os = "macos"),
        not(target_os = "ios"),
        not(target_os = "android")
    )
))]
fn restore_listed_os(receipt: &TrashReceipt) -> Result<(), TerminalError> {
    restore_listed(
        receipt,
        trash::os_limited::list,
        trash::os_limited::restore_all,
    )
}

#[cfg(not(any(
    windows,
    all(
        unix,
        not(target_os = "macos"),
        not(target_os = "ios"),
        not(target_os = "android")
    )
)))]
fn restore_listed_os(receipt: &TrashReceipt) -> Result<(), TerminalError> {
    Err(trash_error(
        FileErrorKind::NotSupported,
        format!(
            "{} can't be put back from the Trash on this system.",
            display_name(&receipt.path)
        ),
    ))
}

/// Whether `path` lies inside a Trash folder (`~/.Trash`, a volume's
/// `.Trashes/<uid>`), so a restore can only ever move an item out of the Trash.
fn is_in_trash_folder(path: &Path) -> bool {
    path.is_absolute()
        && !path.components().any(|c| c == Component::ParentDir)
        && path.parent().is_some_and(|parent| {
            parent.components().any(
                |c| matches!(c, Component::Normal(name) if name == ".Trash" || name == ".Trashes"),
            )
        })
}

/// Move the item at `trash_path` (where the Trash put it) back to `original`,
/// never over an item that took that path since.
fn restore_moved(trash_path: &str, original: &str) -> Result<(), TerminalError> {
    let name = display_name(original);
    let from = Path::new(trash_path);
    if !is_in_trash_folder(from) {
        return Err(TerminalError::InvalidParams(format!(
            "{name}: the item to restore is not in the Trash"
        )));
    }
    if std::fs::symlink_metadata(from).is_err() {
        return Err(trash_error(
            FileErrorKind::NotFound,
            format!("{name} is no longer in the Trash."),
        ));
    }
    if let Some(parent) = fs_path(original)?.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            return Err(trash_error(
                FileErrorKind::NotFound,
                format!("The folder {name} was in is gone."),
            ));
        }
    }
    termihub_core::files::local::rename_no_replace_sync(trash_path, original).map_err(|err| {
        if err.kind() == std::io::ErrorKind::AlreadyExists {
            taken_error(&name)
        } else {
            trash_error(
                FileErrorKind::Failed,
                format!("{name} couldn't be put back: {err}"),
            )
        }
    })
}

fn taken_error(name: &str) -> TerminalError {
    trash_error(
        FileErrorKind::AlreadyExists,
        format!("{name} can't go back: something else has that name there now."),
    )
}

/// `path` with its parent folder resolved, the way the `trash` crate records
/// an item's old path, so two spellings of one place compare equal.
// Used where the Trash lists its items (Windows, freedesktop) and in tests.
#[cfg_attr(
    any(target_os = "macos", target_os = "ios", target_os = "android"),
    allow(dead_code)
)]
fn comparable(path: &Path) -> PathBuf {
    let resolved = match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) => match std::fs::canonicalize(parent) {
            Ok(parent) => parent.join(name),
            Err(_) => path.to_path_buf(),
        },
        _ => path.to_path_buf(),
    };
    crate::files::open_folder::strip_verbatim_prefix(resolved)
}

/// Restore through a Trash that lists its items (Windows, freedesktop): the
/// newest item whose old path is the receipt's and that was deleted no earlier
/// than the receipt's move. `list` and `restore` are the Trash's calls, so
/// tests never touch the real Trash.
// Used where the Trash lists its items (Windows, freedesktop) and in tests.
#[cfg_attr(
    any(target_os = "macos", target_os = "ios", target_os = "android"),
    allow(dead_code)
)]
pub(crate) fn restore_listed(
    receipt: &TrashReceipt,
    list: impl FnOnce() -> Result<Vec<trash::TrashItem>, trash::Error>,
    restore: impl FnOnce(Vec<trash::TrashItem>) -> Result<(), trash::Error>,
) -> Result<(), TerminalError> {
    let name = display_name(&receipt.path);
    let original = fs_path(&receipt.path)?;
    let wanted = comparable(&original);
    let file_name = original.file_name().map(|n| n.to_os_string());
    let items = list().map_err(|err| {
        trash_error(
            FileErrorKind::Failed,
            format!("The Trash couldn't be read: {err}"),
        )
    })?;
    let item = items
        .into_iter()
        .filter(|item| file_name.as_deref() == Some(item.name.as_os_str()))
        .filter(|item| item.time_deleted >= receipt.trashed_at - DELETED_AT_SLACK_SECS)
        .filter(|item| comparable(&item.original_path()) == wanted)
        .max_by_key(|item| item.time_deleted)
        .ok_or_else(|| {
            trash_error(
                FileErrorKind::NotFound,
                format!("{name} is no longer in the Trash."),
            )
        })?;
    restore(vec![item]).map_err(|err| match err {
        trash::Error::RestoreCollision { .. } => taken_error(&name),
        other => trash_error(
            FileErrorKind::Failed,
            format!("{name} couldn't be put back: {other}"),
        ),
    })
}

/// The Trash folder to show where it is a plain folder: `~/.Trash` on macOS,
/// `$XDG_DATA_HOME/Trash/files` on Linux / BSD. `None` on Windows, whose
/// Recycle Bin is a shell folder (`shell:RecycleBinFolder`).
pub fn trash_folder() -> Option<PathBuf> {
    trash_folder_in(dirs::home_dir(), dirs::data_dir())
}

/// [`trash_folder`] from the given home and data folders, for tests.
pub(crate) fn trash_folder_in(home: Option<PathBuf>, data: Option<PathBuf>) -> Option<PathBuf> {
    if cfg!(windows) {
        None
    } else if cfg!(target_os = "macos") {
        home.map(|h| h.join(".Trash"))
    } else {
        data.map(|d| d.join("Trash").join("files"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;

    fn item(original: &Path, deleted: i64, id: &str) -> trash::TrashItem {
        trash::TrashItem {
            id: OsString::from(id),
            name: original.file_name().unwrap().to_os_string(),
            original_parent: original.parent().unwrap().to_path_buf(),
            time_deleted: deleted,
        }
    }

    fn receipt(path: &Path, trashed_at: i64) -> TrashReceipt {
        TrashReceipt {
            path: path.to_str().unwrap().to_string(),
            trash_path: None,
            trashed_at,
            restorable: true,
        }
    }

    #[test]
    fn move_to_trash_hands_the_existing_item_to_the_trash() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notes.txt");
        std::fs::write(&file, "x").unwrap();
        let mut seen = None;
        let receipt = move_to_trash_with(
            file.to_str().unwrap(),
            |p| {
                seen = Some(p.to_path_buf());
                Ok(None)
            },
            true,
        )
        .unwrap();
        assert_eq!(seen.as_deref(), Some(file.as_path()));
        assert_eq!(receipt.path, file.to_str().unwrap());
        assert!(receipt.restorable);
        assert!(receipt.trashed_at > 0);
        // The seam did nothing, so the file is untouched.
        assert!(file.exists());
    }

    #[test]
    fn a_receipt_records_where_the_item_landed() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "x").unwrap();
        let landed = dir.path().join(".Trash").join("a 10.23.45.txt");
        let receipt =
            move_to_trash_with(file.to_str().unwrap(), |_| Ok(Some(landed.clone())), false)
                .unwrap();
        assert_eq!(receipt.trash_path.as_deref(), landed.to_str());
        assert!(receipt.restorable);
    }

    #[test]
    fn without_a_place_or_a_restoring_trash_the_item_cannot_be_put_back() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "x").unwrap();
        let receipt = move_to_trash_with(file.to_str().unwrap(), |_| Ok(None), false).unwrap();
        assert!(!receipt.restorable);
    }

    #[test]
    fn move_to_trash_of_a_missing_item_is_not_found_and_never_calls_the_trash() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("gone.txt");
        let err = move_to_trash_with(
            missing.to_str().unwrap(),
            |_| panic!("the trash must not be asked for a missing item"),
            true,
        )
        .expect_err("missing");
        assert_eq!(err.code(), crate::utils::errors::IpcErrorCode::NotFound);
    }

    #[test]
    fn a_trash_refusal_is_not_supported_and_says_why() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "x").unwrap();
        let err = move_to_trash_with(
            file.to_str().unwrap(),
            |_| {
                Err(trash::Error::Unknown {
                    description: "no trash on this volume".into(),
                })
            },
            true,
        )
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
        let err = move_to_trash_with(
            dir.path().to_str().unwrap(),
            |_| Err(trash::Error::TargetedRoot),
            true,
        )
        .expect_err("root");
        assert_eq!(err.code(), crate::utils::errors::IpcErrorCode::NotSupported);
        assert!(err.display_message().contains("root folder"));
    }

    #[test]
    fn restore_moves_the_item_back_from_where_the_trash_put_it() {
        let dir = tempfile::tempdir().unwrap();
        let trash = dir.path().join(".Trash");
        std::fs::create_dir(&trash).unwrap();
        let original = dir.path().join("notes.txt");
        let landed = trash.join("notes 10.23.45.txt");
        std::fs::write(&landed, "kept").unwrap();
        restore_from_trash(&TrashReceipt {
            path: original.to_str().unwrap().to_string(),
            trash_path: Some(landed.to_str().unwrap().to_string()),
            trashed_at: 0,
            restorable: true,
        })
        .unwrap();
        assert_eq!(std::fs::read_to_string(&original).unwrap(), "kept");
        assert!(!landed.exists());
    }

    #[test]
    fn restore_never_replaces_an_item_that_took_the_old_path() {
        let dir = tempfile::tempdir().unwrap();
        let trash = dir.path().join(".Trash");
        std::fs::create_dir(&trash).unwrap();
        let original = dir.path().join("notes.txt");
        std::fs::write(&original, "new").unwrap();
        let landed = trash.join("notes.txt");
        std::fs::write(&landed, "old").unwrap();
        let err =
            restore_moved(landed.to_str().unwrap(), original.to_str().unwrap()).expect_err("taken");
        assert_eq!(
            err.code(),
            crate::utils::errors::IpcErrorCode::AlreadyExists
        );
        assert_eq!(std::fs::read_to_string(&original).unwrap(), "new");
        assert!(landed.exists());
    }

    #[test]
    fn restore_of_an_item_gone_from_the_trash_is_not_found() {
        let dir = tempfile::tempdir().unwrap();
        let landed = dir.path().join(".Trash").join("notes.txt");
        let original = dir.path().join("notes.txt");
        let err =
            restore_moved(landed.to_str().unwrap(), original.to_str().unwrap()).expect_err("gone");
        assert_eq!(err.code(), crate::utils::errors::IpcErrorCode::NotFound);
        assert!(err.display_message().contains("no longer in the Trash"));
    }

    #[test]
    fn restore_refuses_to_move_anything_from_outside_a_trash_folder() {
        let dir = tempfile::tempdir().unwrap();
        let elsewhere = dir.path().join("secret.txt");
        std::fs::write(&elsewhere, "x").unwrap();
        let target = dir.path().join("copy.txt");
        let err = restore_moved(elsewhere.to_str().unwrap(), target.to_str().unwrap())
            .expect_err("outside");
        assert_eq!(
            err.code(),
            crate::utils::errors::IpcErrorCode::InvalidParams
        );
        assert!(elsewhere.exists());
        assert!(!target.exists());
        let sneaky = dir.path().join(".Trash").join("..").join("secret.txt");
        assert!(!is_in_trash_folder(&sneaky));
    }

    #[test]
    fn a_listing_trash_restores_the_newest_matching_item() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("notes.txt");
        let other = dir.path().join("other.txt");
        let mut restored = Vec::new();
        restore_listed(
            &receipt(&original, 1_000),
            || {
                Ok(vec![
                    item(&original, 1_001, "newest"),
                    item(&original, 1_000, "older"),
                    item(&other, 1_002, "other"),
                ])
            },
            |items| {
                restored = items;
                Ok(())
            },
        )
        .unwrap();
        let ids: Vec<_> = restored.iter().map(|i| i.id.clone()).collect();
        assert_eq!(ids, vec![OsString::from("newest")]);
    }

    #[test]
    fn a_listing_trash_ignores_an_older_delete_of_the_same_path() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("notes.txt");
        let err = restore_listed(
            &receipt(&original, 10_000),
            || {
                Ok(vec![item(
                    &original,
                    10_000 - DELETED_AT_SLACK_SECS - 1,
                    "old",
                )])
            },
            |_| panic!("an older delete must not be restored"),
        )
        .expect_err("not found");
        assert_eq!(err.code(), crate::utils::errors::IpcErrorCode::NotFound);
    }

    #[test]
    fn a_listing_trash_collision_reads_as_taken() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("notes.txt");
        let err = restore_listed(
            &receipt(&original, 1_000),
            || Ok(vec![item(&original, 1_000, "it")]),
            |items| {
                Err(trash::Error::RestoreCollision {
                    path: original.clone(),
                    remaining_items: items,
                })
            },
        )
        .expect_err("collision");
        assert_eq!(
            err.code(),
            crate::utils::errors::IpcErrorCode::AlreadyExists
        );
    }

    #[test]
    fn the_trash_folder_is_a_plain_folder_except_on_windows() {
        let home = PathBuf::from("/home/u");
        let data = PathBuf::from("/home/u/.local/share");
        let folder = trash_folder_in(Some(home.clone()), Some(data.clone()));
        if cfg!(windows) {
            assert_eq!(folder, None);
        } else if cfg!(target_os = "macos") {
            assert_eq!(folder, Some(home.join(".Trash")));
        } else {
            assert_eq!(folder, Some(data.join("Trash").join("files")));
        }
    }
}

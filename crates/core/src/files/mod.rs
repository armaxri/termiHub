pub mod browser;
pub mod copy;
pub mod copy_guard;
pub mod drives;
pub mod entry_name;
pub mod free_space;
pub mod listing;
pub mod local;
pub mod owner;
pub mod partial;
pub mod paste_guard;
pub mod ranged;
pub mod raw_path;
pub mod replace;
pub mod replace_preview;
#[cfg(any(feature = "docker", all(feature = "wsl", windows), test))]
pub(crate) mod replace_sh;
pub mod shared_fs;
pub mod transfer;
pub mod utils;
pub mod whole_file;

pub use browser::FileBrowser;
pub use listing::{
    check_listing, list_page, ListPage, PageRequest, PagedListing, MAX_LISTING_BYTES,
    MAX_LISTING_ENTRIES,
};
pub use local::LocalFileBrowser;
pub use ranged::{RangedFileAccess, MAX_RANGE_BYTES};
pub use replace::{write_replacing, write_replacing_sync, ReplacePlan, WriteOutcome};
pub use replace_preview::ReplacePreview;
pub use whole_file::{
    check_whole_file_read, check_whole_file_write, MAX_AGENT_REQUEST_LINE_BYTES,
    MAX_WHOLE_FILE_READ_BYTES, MAX_WHOLE_FILE_WRITE_BYTES,
};

use serde::{Deserialize, Serialize};

use crate::errors::FileError;

/// Hard ceiling on the number of bytes a single in-memory remote file read may
/// buffer.
///
/// The remote file readers (SFTP and Docker) pull the whole file into a `Vec`,
/// so an unbounded read of a huge — or hostile — file can exhaust host memory
/// and OOM the app. This cap is defense-in-depth *behind* the frontend
/// large-file guard (which warns around ~10 MiB and lets the user "Open
/// anyway"): it is set generously above that threshold so a legitimate
/// "Open anyway" on a moderately large file (tens of MiB) still works, while a
/// pathological multi-GB file is rejected with a clean [`FileError::TooLarge`]
/// instead of a panic or an out-of-memory crash.
///
/// Shared by every remote backend so the size policy can never drift between
/// the SFTP and Docker paths (the finding's "share one size policy" point),
/// and by the local whole-file read an agent serves (#7663).
pub const MAX_REMOTE_READ_BYTES: u64 = 256 * 1024 * 1024;

/// Reject an in-memory read whose size exceeds [`MAX_REMOTE_READ_BYTES`].
///
/// Callers `stat` the remote file first and pass the reported size here to fail
/// fast before streaming anything; the streaming read then re-checks the bytes
/// actually received, so a server that under-reports its size cannot slip past
/// the cap. Returns [`FileError::TooLarge`] carrying the offending size and the
/// limit, never a panic.
pub fn check_read_size(size: u64) -> Result<(), FileError> {
    if size > MAX_REMOTE_READ_BYTES {
        Err(FileError::TooLarge {
            size,
            limit: MAX_REMOTE_READ_BYTES,
        })
    } else {
        Ok(())
    }
}

/// Which attribute-changing operations a [`FileBrowser`] actually performs —
/// chmod ([`set_permissions`](FileBrowser::set_permissions)), chown
/// ([`set_owner`](FileBrowser::set_owner)) and symlink creation
/// ([`create_symlink`](FileBrowser::create_symlink)).
///
/// Every backend implements those three trait methods, but most only return
/// [`FileError::NotSupported`]; this is the per-browser answer the file-browser
/// UI gates its permission, owner and symlink actions on (#4353). Reported by
/// [`FileBrowser::attribute_ops`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct FileAttributeOps {
    /// Whether `set_permissions` (chmod) is performed.
    pub permissions: bool,
    /// Whether `set_owner` (chown) is performed.
    pub owner: bool,
    /// Whether `create_symlink` is performed.
    pub symlink: bool,
}

impl FileAttributeOps {
    /// No attribute operation is supported (the default).
    pub const NONE: Self = Self {
        permissions: false,
        owner: false,
        symlink: false,
    };

    /// chmod, chown and symlink are all supported.
    pub const ALL: Self = Self {
        permissions: true,
        owner: true,
        symlink: true,
    };

    /// [`ALL`](Self::ALL) when `supported`, else [`NONE`](Self::NONE).
    pub const fn all_if(supported: bool) -> Self {
        if supported {
            Self::ALL
        } else {
            Self::NONE
        }
    }
}

/// A file or directory entry returned by file browsing operations.
///
/// This is the unified structure used by both the desktop and agent crates.
/// Field names are serialized as camelCase for the frontend.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_directory: bool,
    #[cfg_attr(test, ts(type = "number"))]
    pub size: u64,
    /// ISO 8601 timestamp.
    pub modified: String,
    /// Unix "rwxrwxrwx" format as `ls -l` prints it, setuid/setgid/sticky
    /// included as `s`/`S`/`t`/`T`; `None` when not available.
    pub permissions: Option<String>,
    /// Writability hint: `Some(false)` read-only, `Some(true)` writable, `None`
    /// unknown (permissions absent or the backend does not derive it). A
    /// listing derives it cheaply from the permission string (see
    /// [`utils::writable_from_permissions`]): `Some(false)` only when *no* class
    /// may write. A local single-file stat asks the OS whether the current user
    /// may write the file (#8664). The authoritative answer for a remote file
    /// comes from an SFTP write-open probe.
    pub writable: Option<bool>,
    /// True when this entry is a symbolic link. Populated by backends that can
    /// tell cheaply (the FTP listing parser, and the local filesystem browsers
    /// via `symlink_metadata`); `false` otherwise. `#[serde(default)]` keeps
    /// older persisted/round-tripped JSON without the field deserializing.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub is_symlink: bool,
    /// The link target, when the backend could determine it cheaply — e.g. the
    /// `-> target` suffix of a Unix `ls -l` FTP line, or `read_link` for a local
    /// entry. `None` for non-links and for formats that do not carry a target
    /// (MLSD `type=link`, SFTP `readdir`). `#[serde(default)]` for compatibility.
    #[serde(default)]
    #[cfg_attr(test, ts(optional = nullable))]
    pub symlink_target: Option<String>,
    /// True when the filesystem itself marks the entry hidden: the Windows
    /// `FILE_ATTRIBUTE_HIDDEN` attribute of a local entry (`NTUSER.DAT`,
    /// `AppData`, `desktop.ini`). `false` on every other platform and backend,
    /// where a hidden entry is a dot-name, which the frontend checks itself
    /// (#7185). Omitted from the wire when `false`; `#[serde(default)]` keeps
    /// older agents and persisted JSON without the field deserializing.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub hidden: bool,
    /// True when the entry's name is not valid UTF-8 on its system (#7735).
    ///
    /// `name` and `path` then hold a lossy decode (each undecodable byte
    /// becomes U+FFFD), so they do not address the entry: the UI marks it and
    /// disables the actions that would act on it. Set by the local listing
    /// (the desktop and the agent) and the SFTP backend (#7825). Omitted
    /// from the wire when `false`; `#[serde(default)]` keeps older agents and
    /// persisted JSON without the field deserializing.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub undecodable_name: bool,
    /// The entry's full path as raw bytes, when it is not valid UTF-8 (#7824):
    /// unpadded base64url of the path bytes. Set by the local listing and
    /// stat on Unix (the desktop and the agent), never for a local entry on
    /// Windows, whose names are UTF-16; and by SFTP on any desktop, as the
    /// server names files by bytes (#7825). No other remote backend sets it.
    /// A request addresses the entry by [`raw_path::raw_address`] of it, in
    /// place of the lossy `path`. Omitted from the wire when `None`; older agents never send it,
    /// so the UI keeps such an entry's actions disabled there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub raw_path: Option<String>,
    /// Who owns the entry (#8318): its numeric user and group ids and, where
    /// the host could resolve them, their names. Set by the local listing
    /// and stat on Unix (the desktop and the agent; names from the host's
    /// user and group databases) and by SFTP (ids only: the protocol carries
    /// no names). `None` elsewhere. Omitted from the wire when `None`;
    /// `#[serde(default)]` keeps older agents and persisted JSON
    /// deserializing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub owner: Option<owner::FileOwner>,
}

#[cfg(test)]
mod tests {
    use super::{FileAttributeOps, FileEntry};

    #[test]
    fn file_attribute_ops_default_is_none_and_serializes_camel_case() {
        assert_eq!(FileAttributeOps::default(), FileAttributeOps::NONE);
        assert_eq!(FileAttributeOps::all_if(true), FileAttributeOps::ALL);
        assert_eq!(FileAttributeOps::all_if(false), FileAttributeOps::NONE);
        let json = serde_json::to_value(FileAttributeOps::ALL).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"permissions": true, "owner": true, "symlink": true})
        );
    }

    #[test]
    fn symlink_fields_serialize_camel_case() {
        let entry = FileEntry {
            name: "link".to_string(),
            path: "/pub/link".to_string(),
            is_symlink: true,
            symlink_target: Some("target".to_string()),
            ..Default::default()
        };
        let v = serde_json::to_value(&entry).unwrap();
        assert_eq!(v["isSymlink"], true);
        assert_eq!(v["symlinkTarget"], "target");
        // snake_case keys must never appear.
        assert!(v.get("is_symlink").is_none());
        assert!(v.get("symlink_target").is_none());
    }

    #[test]
    fn hidden_flag_is_omitted_when_false_and_camel_case_when_true() {
        let plain = serde_json::to_value(FileEntry::default()).unwrap();
        assert!(plain.get("hidden").is_none(), "false stays off the wire");
        let hidden = FileEntry {
            name: "NTUSER.DAT".to_string(),
            hidden: true,
            ..Default::default()
        };
        let v = serde_json::to_value(&hidden).unwrap();
        assert_eq!(v["hidden"], true);
        let back: FileEntry = serde_json::from_value(v).unwrap();
        assert!(back.hidden);
    }

    #[test]
    fn old_json_without_symlink_fields_deserializes() {
        // A payload persisted before the symlink fields existed must still
        // deserialize, defaulting `is_symlink`/`symlink_target`.
        let json = serde_json::json!({
            "name": "file.txt",
            "path": "/file.txt",
            "isDirectory": false,
            "size": 12,
            "modified": "2026-01-01T00:00:00Z",
            "permissions": "rw-r--r--",
            "writable": true
        });
        let entry: FileEntry = serde_json::from_value(json).unwrap();
        assert_eq!(entry.name, "file.txt");
        assert!(!entry.is_symlink);
        assert_eq!(entry.symlink_target, None);
        assert!(!entry.hidden);
        assert!(!entry.undecodable_name);
    }

    #[test]
    fn undecodable_name_flag_is_omitted_when_false_and_camel_case_when_true() {
        let plain = serde_json::to_value(FileEntry::default()).unwrap();
        assert!(
            plain.get("undecodableName").is_none(),
            "false stays off the wire"
        );
        let entry = FileEntry {
            name: "caf\u{FFFD}.txt".to_string(),
            undecodable_name: true,
            ..Default::default()
        };
        let v = serde_json::to_value(&entry).unwrap();
        assert_eq!(v["undecodableName"], true);
        assert!(v.get("undecodable_name").is_none());
        let back: FileEntry = serde_json::from_value(v).unwrap();
        assert!(back.undecodable_name);
    }

    // --- read-size cap ---

    use super::{check_read_size, MAX_REMOTE_READ_BYTES};
    use crate::errors::FileError;

    #[test]
    fn check_read_size_allows_under_and_at_the_cap() {
        // A small file, a mid-size "Open anyway" file, and a file exactly at the
        // cap must all pass — the guard only rejects what is strictly larger.
        assert!(check_read_size(0).is_ok());
        assert!(check_read_size(50 * 1024 * 1024).is_ok());
        assert!(check_read_size(MAX_REMOTE_READ_BYTES).is_ok());
    }

    #[test]
    fn check_read_size_rejects_over_the_cap_with_a_typed_error() {
        // A pathological multi-GB file is rejected cleanly (never OOM/panic) with
        // a typed error carrying both the offending size and the limit.
        let size = MAX_REMOTE_READ_BYTES + 1;
        match check_read_size(size) {
            Err(FileError::TooLarge { size: got, limit }) => {
                assert_eq!(got, size);
                assert_eq!(limit, MAX_REMOTE_READ_BYTES);
            }
            other => panic!("expected TooLarge, got {other:?}"),
        }

        // A hostile multi-GB advertisement is likewise rejected, not attempted.
        assert!(matches!(
            check_read_size(8 * 1024 * 1024 * 1024),
            Err(FileError::TooLarge { .. })
        ));
    }

    #[test]
    fn read_cap_is_generously_above_the_frontend_warn_threshold() {
        // The frontend large-file guard warns around 10 MiB; the backend cap must
        // sit well above it so a legitimate "Open anyway" on a tens-of-MiB file
        // still succeeds while multi-GB files are stopped.
        const _: () = assert!(MAX_REMOTE_READ_BYTES >= 128 * 1024 * 1024);
    }
}

//! Keep the old vault when the master-password store is reset (#7669).
//!
//! A reset used to delete `credentials.enc`. A reset chosen by mistake (a
//! transient read error shown as corruption, a password remembered later) then
//! lost every saved credential for good. Instead the file is renamed to
//! `credentials.enc.reset-<UTC timestamp>` next to it and made owner-only, so
//! it can be restored with the old master password.
//!
//! Restoring (#9017) never renames the backup over the live file, which would
//! replace every password saved since the reset. Instead [`list`] finds the
//! kept files, [`open`] decrypts one with its old master password into an
//! [`OpenedVault`], and the caller merges it into the current store through
//! the older-export import ([`vault::plan_import`](super::vault::plan_import)
//! / [`vault::apply_import`](super::vault::apply_import)): new entries are
//! added, a secret saved since the reset is kept unless the user chooses to
//! replace it, and the backup file itself is left untouched.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::Serialize;
use zeroize::Zeroizing;

use super::master_password::{UnlockFailure, WRONG_MASTER_PASSWORD_MESSAGE};
use super::vault::{OpenedVault, VaultError};
use super::{CredentialStore, MasterPasswordStore};

/// The infix between the vault's file name and the timestamp.
const RESET_INFIX: &str = ".reset-";

/// Rename `path` to a fresh `<name>.reset-<timestamp>` sibling and return it.
///
/// Never overwrites an earlier backup: a second reset within the same second
/// gets a `-2`, `-3`, … suffix. The backup is made owner-only on Unix (it holds
/// the encrypted vault).
pub(crate) fn move_aside(path: &Path) -> io::Result<PathBuf> {
    let stamp = chrono::Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    let backup = free_backup_path(path, &stamp)?;
    fs::rename(path, &backup)?;
    restrict_to_owner(&backup)?;
    Ok(backup)
}

/// The first `<name>.reset-<stamp>[-N]` sibling of `path` that does not exist.
fn free_backup_path(path: &Path, stamp: &str) -> io::Result<PathBuf> {
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no file name"))?
        .to_string_lossy();
    let base = format!("{name}{RESET_INFIX}{stamp}");
    let mut candidate = path.with_file_name(&base);
    let mut n = 2u32;
    while candidate.exists() {
        candidate = path.with_file_name(format!("{base}-{n}"));
        n += 1;
    }
    Ok(candidate)
}

/// A kept `credentials.enc.reset-*` file, as the restore list shows it.
/// Carries no secrets.
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResetBackupInfo {
    /// The file name (`credentials.enc.reset-<stamp>[-N]`). The restore
    /// commands take this name, never a path.
    pub name: String,
    /// When the reset happened (RFC 3339, UTC), read from the name's stamp.
    /// `None` when the stamp cannot be read.
    pub reset_at: Option<String>,
}

/// The RFC 3339 time in a backup name's stamp (`20261215T101500Z[-N]`).
fn stamp_time(stamp: &str) -> Option<String> {
    let core = stamp.split('-').next()?;
    let naive = chrono::NaiveDateTime::parse_from_str(core, "%Y%m%dT%H%M%SZ").ok()?;
    Some(naive.and_utc().to_rfc3339())
}

/// The kept reset backups of the vault at `vault_path`, newest first.
///
/// Only regular files named `<vault name>.reset-<stamp>` are listed. A
/// missing folder lists nothing.
pub(crate) fn list(vault_path: &Path) -> io::Result<Vec<ResetBackupInfo>> {
    let Some(dir) = vault_path.parent() else {
        return Ok(Vec::new());
    };
    let Some(vault_name) = vault_path.file_name().map(|n| n.to_string_lossy()) else {
        return Ok(Vec::new());
    };
    let prefix = format!("{vault_name}{RESET_INFIX}");
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let mut backups: Vec<ResetBackupInfo> = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(stamp) = name.strip_prefix(&prefix) else {
            continue;
        };
        if stamp.is_empty() || !entry.file_type()?.is_file() {
            continue;
        }
        backups.push(ResetBackupInfo {
            reset_at: stamp_time(stamp),
            name,
        });
    }
    // The stamp sorts by time; a counter suffix sorts after its base stamp.
    backups.sort_by(|a, b| b.name.cmp(&a.name));
    Ok(backups)
}

/// The path of the backup called `name` next to `vault_path`.
///
/// `name` must be one of the names [`list`] returns: a bare file name (no
/// separators, no `..`) that starts with `<vault name>.reset-`. Anything
/// else, or a name with no such file, is refused, so the restore can never be
/// pointed at another file.
pub(crate) fn resolve(
    vault_path: &Path,
    name: &str,
) -> Result<(PathBuf, ResetBackupInfo), VaultError> {
    let found = list(vault_path)
        .map_err(|e| VaultError::Other {
            message: format!("Could not look for kept saved passwords: {e}"),
        })?
        .into_iter()
        .find(|b| b.name == name);
    match found {
        Some(info) => Ok((vault_path.with_file_name(&info.name), info)),
        None => Err(VaultError::InvalidFile {
            message: "That kept file of saved passwords no longer exists.".to_string(),
        }),
    }
}

/// Decrypt the backup at `path` with its old master password.
///
/// Reads only: the backup file is opened through a throwaway
/// [`MasterPasswordStore`] that is never written to, and locked (zeroized)
/// before returning. A wrong password is
/// [`VaultError::WrongMasterPassword`]; an unreadable or damaged file names
/// why.
pub(crate) fn open(
    path: &Path,
    reset_at: Option<String>,
    password: &str,
) -> Result<OpenedVault, VaultError> {
    let store = MasterPasswordStore::new(path.to_path_buf());
    store.unlock_classified(password).map_err(|f| match f {
        UnlockFailure::WrongPassword => VaultError::WrongMasterPassword {
            message: WRONG_MASTER_PASSWORD_MESSAGE.to_string(),
        },
        UnlockFailure::Unreadable(detail) => VaultError::Other {
            message: format!("Could not read the kept saved passwords: {detail}"),
        },
        UnlockFailure::Corrupted(detail) => VaultError::InvalidFile {
            message: format!("The kept saved passwords are damaged: {detail}"),
        },
        other @ UnlockFailure::NewerVersion { .. } => VaultError::UnsupportedVersion {
            message: other.to_string(),
        },
    })?;
    let read = (|| -> anyhow::Result<Vec<_>> {
        let mut entries = Vec::new();
        for key in store.list_keys()? {
            if let Some(value) = store.get(&key)? {
                entries.push((key, Zeroizing::new(value)));
            }
        }
        Ok(entries)
    })();
    store.lock();
    let entries = read.map_err(|e| VaultError::Other {
        message: format!("Could not read the kept saved passwords: {e}"),
    })?;
    Ok(OpenedVault {
        created_at: reset_at.unwrap_or_default(),
        entries,
    })
}

#[cfg(unix)]
fn restrict_to_owner(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
}

/// On Windows the file keeps the ACL it had in the user's config folder.
#[cfg(not(unix))]
fn restrict_to_owner(_path: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::collections::HashMap;

    use crate::credential::vault::{apply_import, plan_import, ConflictStrategy};
    use crate::credential::{CredentialKey, CredentialType, StorageMode};

    const OLD_PW: &str = "old master password";
    const NEW_PW: &str = "new master password";

    fn key(id: &str) -> CredentialKey {
        CredentialKey::new(id, CredentialType::Password)
    }

    /// An old store holding `a` and `b`, reset, then a new store holding a
    /// newer `b` and a `c` saved since. Returns the vault path, the new store
    /// and the kept backup's name.
    fn reset_then_save_more(dir: &Path) -> (PathBuf, MasterPasswordStore, String) {
        let vault = dir.join("credentials.enc");
        let old = MasterPasswordStore::new(vault.clone());
        old.setup(OLD_PW).unwrap();
        old.set(&key("a"), "old-a").unwrap();
        old.set(&key("b"), "old-b").unwrap();
        let backup = old.reset().unwrap().unwrap();
        drop(old);

        let new = MasterPasswordStore::new(vault.clone());
        new.setup(NEW_PW).unwrap();
        new.set(&key("b"), "new-b").unwrap();
        new.set(&key("c"), "new-c").unwrap();
        let name = backup.file_name().unwrap().to_string_lossy().into_owned();
        (vault, new, name)
    }

    #[test]
    fn stamp_time_reads_the_stamp_and_its_counter_form() {
        assert_eq!(
            stamp_time("20261215T101500Z").as_deref(),
            Some("2026-12-15T10:15:00+00:00")
        );
        assert_eq!(
            stamp_time("20261215T101500Z-2").as_deref(),
            Some("2026-12-15T10:15:00+00:00")
        );
        assert_eq!(stamp_time("garbage"), None);
    }

    #[test]
    fn list_finds_only_kept_files_newest_first() {
        let dir = tempfile::tempdir().unwrap();
        let vault = dir.path().join("credentials.enc");
        fs::write(&vault, b"live").unwrap();
        fs::write(
            dir.path().join("credentials.enc.reset-20261201T000000Z"),
            b"x",
        )
        .unwrap();
        fs::write(
            dir.path().join("credentials.enc.reset-20261215T101500Z"),
            b"x",
        )
        .unwrap();
        fs::write(dir.path().join("credentials.enc.reset-"), b"x").unwrap();
        fs::write(dir.path().join("other.enc.reset-20261215T101500Z"), b"x").unwrap();
        fs::create_dir(dir.path().join("credentials.enc.reset-20261220T000000Z")).unwrap();

        let names: Vec<String> = list(&vault).unwrap().into_iter().map(|b| b.name).collect();
        assert_eq!(
            names,
            vec![
                "credentials.enc.reset-20261215T101500Z".to_string(),
                "credentials.enc.reset-20261201T000000Z".to_string(),
            ]
        );
    }

    #[test]
    fn list_of_a_missing_folder_is_empty() {
        let dir = tempfile::tempdir().unwrap();
        let vault = dir.path().join("gone").join("credentials.enc");
        assert!(list(&vault).unwrap().is_empty());
    }

    #[test]
    fn resolve_refuses_names_that_are_not_kept_files() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, _new, name) = reset_then_save_more(dir.path());
        assert!(resolve(&vault, &name).is_ok());
        for bad in [
            "credentials.enc",
            "../credentials.enc.reset-20261215T101500Z",
            "credentials.enc.reset-20990101T000000Z",
            "",
        ] {
            assert!(
                matches!(resolve(&vault, bad), Err(VaultError::InvalidFile { .. })),
                "{bad:?} must be refused"
            );
        }
    }

    #[test]
    fn a_missing_kept_file_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, _new, name) = reset_then_save_more(dir.path());
        fs::remove_file(dir.path().join(&name)).unwrap();
        assert!(matches!(
            resolve(&vault, &name),
            Err(VaultError::InvalidFile { .. })
        ));
    }

    #[test]
    fn open_with_a_wrong_password_is_the_typed_error() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, _new, name) = reset_then_save_more(dir.path());
        let (path, _) = resolve(&vault, &name).unwrap();
        match open(&path, None, NEW_PW) {
            Err(VaultError::WrongMasterPassword { message }) => {
                assert_eq!(message, WRONG_MASTER_PASSWORD_MESSAGE)
            }
            other => panic!("expected WrongMasterPassword, got {:?}", other.err()),
        }
    }

    #[test]
    fn open_of_a_damaged_file_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("credentials.enc.reset-20261215T101500Z");
        fs::write(&path, b"not json").unwrap();
        assert!(matches!(
            open(&path, None, OLD_PW),
            Err(VaultError::InvalidFile { .. })
        ));
    }

    #[test]
    fn open_reads_the_old_secrets_and_never_writes_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, _new, name) = reset_then_save_more(dir.path());
        let (path, info) = resolve(&vault, &name).unwrap();
        let before = fs::read(&path).unwrap();

        let opened = open(&path, info.reset_at.clone(), OLD_PW).unwrap();
        let mut got: Vec<(String, String)> = opened
            .entries
            .iter()
            .map(|(k, v)| (k.connection_id.clone(), v.to_string()))
            .collect();
        got.sort();
        assert_eq!(
            got,
            vec![
                ("a".to_string(), "old-a".to_string()),
                ("b".to_string(), "old-b".to_string())
            ]
        );
        assert_eq!(opened.created_at, info.reset_at.unwrap());
        assert_eq!(
            fs::read(&path).unwrap(),
            before,
            "the kept file is untouched"
        );
    }

    #[test]
    fn merge_keeps_the_newer_secret_and_reports_the_overlap() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, new, name) = reset_then_save_more(dir.path());
        let (path, _) = resolve(&vault, &name).unwrap();
        let opened = open(&path, None, OLD_PW).unwrap();

        let preview =
            plan_import(&opened, &new, &StorageMode::MasterPassword, &HashMap::new()).unwrap();
        assert_eq!(preview.new_count, 1, "a is new");
        assert_eq!(preview.conflict_count, 1, "b was saved again since");
        assert_eq!(preview.conflicts[0].connection_id, "b");

        let result = apply_import(&opened, &new, ConflictStrategy::Skip).unwrap();
        assert_eq!(result.imported_count, 1);
        assert_eq!(result.skipped_count, 1);
        assert_eq!(new.get(&key("a")).unwrap().as_deref(), Some("old-a"));
        assert_eq!(new.get(&key("b")).unwrap().as_deref(), Some("new-b"));
        assert_eq!(new.get(&key("c")).unwrap().as_deref(), Some("new-c"));

        // The merge is on disk under the new password, and the kept file stays.
        new.lock();
        new.unlock(NEW_PW).unwrap();
        assert_eq!(new.get(&key("a")).unwrap().as_deref(), Some("old-a"));
        assert!(path.exists());
    }

    #[test]
    fn merge_replaces_a_newer_secret_only_when_asked() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, new, name) = reset_then_save_more(dir.path());
        let (path, _) = resolve(&vault, &name).unwrap();
        let opened = open(&path, None, OLD_PW).unwrap();

        let result = apply_import(&opened, &new, ConflictStrategy::Overwrite).unwrap();
        assert_eq!(result.overwritten_count, 1);
        assert_eq!(new.get(&key("b")).unwrap().as_deref(), Some("old-b"));
        assert_eq!(new.get(&key("c")).unwrap().as_deref(), Some("new-c"));
    }

    #[test]
    fn a_failed_merge_write_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, new, name) = reset_then_save_more(dir.path());
        let (path, _) = resolve(&vault, &name).unwrap();
        let opened = open(&path, None, OLD_PW).unwrap();

        new.set_fail_writes(true);
        assert!(apply_import(&opened, &new, ConflictStrategy::Overwrite).is_err());
        new.set_fail_writes(false);
        assert_eq!(new.get(&key("a")).unwrap(), None);
        assert_eq!(new.get(&key("b")).unwrap().as_deref(), Some("new-b"));
    }

    #[test]
    fn backup_name_carries_the_stamp() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("credentials.enc");
        let backup = free_backup_path(&path, "20261215T101500Z").unwrap();
        assert_eq!(
            backup,
            dir.path().join("credentials.enc.reset-20261215T101500Z")
        );
    }

    #[test]
    fn taken_backup_name_gets_a_counter() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("credentials.enc");
        fs::write(dir.path().join("credentials.enc.reset-S"), b"x").unwrap();
        fs::write(dir.path().join("credentials.enc.reset-S-2"), b"x").unwrap();
        let backup = free_backup_path(&path, "S").unwrap();
        assert_eq!(backup, dir.path().join("credentials.enc.reset-S-3"));
    }
}

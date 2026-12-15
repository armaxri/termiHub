//! Keep the old vault when the master-password store is reset (#7669).
//!
//! A reset used to delete `credentials.enc`. A reset chosen by mistake (a
//! transient read error shown as corruption, a password remembered later) then
//! lost every saved credential for good. Instead the file is renamed to
//! `credentials.enc.reset-<UTC timestamp>` next to it and made owner-only, so
//! it can be renamed back and unlocked with the old master password.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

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

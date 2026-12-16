//! Owner-only directories and files for data other local users must not read
//! or replace (#7674, #7726).
//!
//! A folder in a shared place (the OS temp dir on Linux and macOS) may already
//! exist, created by another local user who could then read or swap what
//! termiHub writes into it. [`ensure_private_dir`] creates the folder if needed
//! and refuses one that is a symlink or belongs to someone else; it then drops
//! every group and other permission.

use std::path::Path;

use anyhow::{bail, Context, Result};

/// Create `dir` (and its parents) if needed and make sure only the current
/// user can use it: not a symlink, owned by the current user, no group or
/// other permissions. `what` names the folder in errors ("Agent binary cache").
pub fn ensure_private_dir(dir: &Path, what: &str) -> Result<()> {
    #[cfg(unix)]
    {
        // SAFETY: `getuid` has no preconditions and cannot fail.
        let uid = unsafe { libc::getuid() };
        ensure_private_dir_for(dir, what, uid)
    }
    #[cfg(not(unix))]
    {
        create_checked(dir, what).map(|_| ())
    }
}

/// [`ensure_private_dir`] for the user `uid`, so a test can stand in for a
/// folder another user owns without being root.
#[cfg(unix)]
pub fn ensure_private_dir_for(dir: &Path, what: &str, uid: u32) -> Result<()> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    let meta = create_checked(dir, what)?;
    if meta.uid() != uid {
        bail!(
            "{what} {} is owned by uid {}, not the current user — refusing to use it",
            dir.display(),
            meta.uid()
        );
    }
    if meta.mode() & 0o077 != 0 {
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
            .with_context(|| format!("Failed to make {what} {} private", dir.display()))?;
    }
    Ok(())
}

/// Create `dir` owner-only (on Unix) and return its own metadata, refusing a
/// symlink.
fn create_checked(dir: &Path, what: &str) -> Result<std::fs::Metadata> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .create(dir)
        .with_context(|| format!("Failed to create {what} {}", dir.display()))?;
    let meta = std::fs::symlink_metadata(dir)
        .with_context(|| format!("Failed to inspect {what} {}", dir.display()))?;
    if meta.file_type().is_symlink() {
        bail!("{what} {} is a symlink — refusing to use it", dir.display());
    }
    Ok(meta)
}

/// Write `data` to the new file `path`, readable and writable by the current
/// user only (`0600` on Unix). Fails if `path` already exists, so nothing
/// planted there beforehand is ever reused.
pub fn write_private_file(path: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;

    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(data)?;
    file.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    fn mode(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[cfg(unix)]
    #[test]
    fn a_new_folder_is_owner_only_and_an_open_one_is_tightened() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("a").join("b");

        ensure_private_dir(&dir, "Test folder").unwrap();
        assert_eq!(mode(&dir), 0o700);

        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        ensure_private_dir(&dir, "Test folder").unwrap();
        assert_eq!(mode(&dir), 0o700);
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_of_another_user_is_refused_and_left_alone() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("theirs");
        std::fs::create_dir(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o777)).unwrap();
        // SAFETY: `getuid` has no preconditions and cannot fail.
        let someone_else = unsafe { libc::getuid() } + 1;

        let err = ensure_private_dir_for(&dir, "Test folder", someone_else).unwrap_err();

        assert!(
            format!("{err:#}").contains("not the current user"),
            "{err:#}"
        );
        assert_eq!(mode(&dir), 0o777, "a refused folder is not touched");
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_is_refused() {
        let tmp = tempfile::tempdir().unwrap();
        let elsewhere = tmp.path().join("elsewhere");
        std::fs::create_dir(&elsewhere).unwrap();
        let dir = tmp.path().join("link");
        std::os::unix::fs::symlink(&elsewhere, &dir).unwrap();

        let err = ensure_private_dir(&dir, "Test folder").unwrap_err();
        assert!(format!("{err:#}").contains("symlink"), "{err:#}");
    }

    #[test]
    fn a_private_file_is_new_and_owner_only() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("f.txt");

        write_private_file(&path, b"secret").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"secret");
        #[cfg(unix)]
        assert_eq!(mode(&path), 0o600);

        let again = write_private_file(&path, b"other").unwrap_err();
        assert_eq!(again.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&path).unwrap(), b"secret");
    }
}

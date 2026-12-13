//! Tests for the one-step file replace on a filesystem path (#7361).

use super::*;

fn dir() -> tempfile::TempDir {
    tempfile::tempdir().expect("tempdir")
}

fn label(path: &Path) -> String {
    path.display().to_string()
}

async fn plan(dest: &Path, partial: &Path) -> ReplacePlan {
    fs_replace_plan(dest.to_path_buf(), partial.to_path_buf()).await
}

async fn replace(partial: &Path, dest: &Path) -> Result<(), FileError> {
    fs_replace_file(partial.to_path_buf(), dest.to_path_buf(), label(dest)).await
}

#[tokio::test]
async fn a_regular_file_is_staged_and_the_partial_is_created() {
    let dir = dir();
    let (dest, partial) = (dir.path().join("a.txt"), dir.path().join(".a.txt.part"));
    std::fs::write(&dest, b"old").unwrap();

    assert_eq!(plan(&dest, &partial).await, ReplacePlan::Staged);
    assert_eq!(std::fs::read(&partial).unwrap(), b"");
    assert_eq!(std::fs::read(&dest).unwrap(), b"old", "dest untouched");
}

#[tokio::test]
async fn a_missing_destination_is_staged() {
    let dir = dir();
    let (dest, partial) = (dir.path().join("new.txt"), dir.path().join(".new.part"));

    assert_eq!(plan(&dest, &partial).await, ReplacePlan::Staged);
    assert!(partial.exists());
    assert!(!dest.exists(), "planning never creates the destination");
}

#[tokio::test]
async fn a_resumed_partial_keeps_its_bytes() {
    let dir = dir();
    let (dest, partial) = (dir.path().join("a.txt"), dir.path().join(".a.txt.part"));
    std::fs::write(&partial, b"half").unwrap();

    assert_eq!(plan(&dest, &partial).await, ReplacePlan::Staged);
    assert_eq!(std::fs::read(&partial).unwrap(), b"half");
}

#[tokio::test]
async fn a_directory_destination_is_written_in_place() {
    let dir = dir();
    let (dest, partial) = (dir.path().join("sub"), dir.path().join(".sub.part"));
    std::fs::create_dir(&dest).unwrap();

    assert_eq!(
        plan(&dest, &partial).await,
        ReplacePlan::InPlace { existed: true }
    );
    assert!(!partial.exists(), "no partial for an in-place write");
}

#[tokio::test]
async fn a_missing_folder_is_written_in_place() {
    let dir = dir();
    let dest = dir.path().join("gone").join("a.txt");
    let partial = dir.path().join("gone").join(".a.txt.part");

    assert_eq!(
        plan(&dest, &partial).await,
        ReplacePlan::InPlace { existed: false }
    );
}

#[tokio::test]
async fn replace_moves_the_partial_over_the_destination() {
    let dir = dir();
    let (dest, partial) = (dir.path().join("a.txt"), dir.path().join(".a.txt.part"));
    std::fs::write(&dest, b"old").unwrap();
    std::fs::write(&partial, b"new bytes").unwrap();

    replace(&partial, &dest).await.unwrap();

    assert_eq!(std::fs::read(&dest).unwrap(), b"new bytes");
    assert!(!partial.exists());
}

#[tokio::test]
async fn replace_creates_a_destination_that_was_not_there() {
    let dir = dir();
    let (dest, partial) = (dir.path().join("a.txt"), dir.path().join(".a.txt.part"));
    std::fs::write(&partial, b"new").unwrap();

    replace(&partial, &dest).await.unwrap();

    assert_eq!(std::fs::read(&dest).unwrap(), b"new");
}

#[tokio::test]
async fn replace_without_a_partial_is_not_found_and_keeps_the_destination() {
    let dir = dir();
    let (dest, partial) = (dir.path().join("a.txt"), dir.path().join(".a.txt.part"));
    std::fs::write(&dest, b"old").unwrap();

    let err = replace(&partial, &dest).await.unwrap_err();

    assert!(matches!(err, FileError::NotFound(_)), "{err:?}");
    assert_eq!(std::fs::read(&dest).unwrap(), b"old");
}

#[tokio::test]
async fn replace_refuses_a_directory_destination() {
    let dir = dir();
    let (dest, partial) = (dir.path().join("sub"), dir.path().join(".sub.part"));
    std::fs::create_dir(&dest).unwrap();
    std::fs::write(&partial, b"new").unwrap();

    let err = replace(&partial, &dest).await.unwrap_err();

    assert!(matches!(err, FileError::NotSupported), "{err:?}");
    assert!(dest.is_dir());
    assert_eq!(std::fs::read(&partial).unwrap(), b"new", "partial kept");
}

#[cfg(unix)]
mod unix {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    fn mode(path: &Path) -> u32 {
        std::fs::metadata(path).unwrap().permissions().mode() & 0o7777
    }

    fn chmod(path: &Path, mode: u32) {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    #[tokio::test]
    async fn replace_keeps_the_mode_of_the_file_it_replaces() {
        let dir = dir();
        let (dest, partial) = (dir.path().join("run.sh"), dir.path().join(".run.sh.part"));
        std::fs::write(&dest, b"old").unwrap();
        chmod(&dest, 0o750);
        std::fs::write(&partial, b"new").unwrap();
        chmod(&partial, 0o600);

        replace(&partial, &dest).await.unwrap();

        assert_eq!(std::fs::read(&dest).unwrap(), b"new");
        assert_eq!(mode(&dest), 0o750);
    }

    #[tokio::test]
    async fn a_symlink_destination_is_written_in_place() {
        let dir = dir();
        let real = dir.path().join("real.txt");
        let (dest, partial) = (dir.path().join("link.txt"), dir.path().join(".link.part"));
        std::fs::write(&real, b"old").unwrap();
        std::os::unix::fs::symlink(&real, &dest).unwrap();

        assert_eq!(
            plan(&dest, &partial).await,
            ReplacePlan::InPlace { existed: true }
        );
        assert!(!partial.exists());
    }

    #[tokio::test]
    async fn a_dangling_symlink_destination_is_written_in_place() {
        let dir = dir();
        let (dest, partial) = (dir.path().join("link.txt"), dir.path().join(".link.part"));
        std::os::unix::fs::symlink(dir.path().join("nowhere"), &dest).unwrap();

        assert_eq!(
            plan(&dest, &partial).await,
            ReplacePlan::InPlace { existed: true }
        );
    }

    #[tokio::test]
    async fn a_file_with_another_hard_link_is_written_in_place() {
        let dir = dir();
        let (dest, partial) = (dir.path().join("a.txt"), dir.path().join(".a.txt.part"));
        std::fs::write(&dest, b"old").unwrap();
        std::fs::hard_link(&dest, dir.path().join("other-name.txt")).unwrap();

        assert_eq!(
            plan(&dest, &partial).await,
            ReplacePlan::InPlace { existed: true }
        );
        assert!(!partial.exists());
    }

    /// A rename would get around the write protection an in-place write
    /// respects.
    #[tokio::test]
    async fn a_read_only_file_is_written_in_place() {
        let dir = dir();
        let (dest, partial) = (dir.path().join("a.txt"), dir.path().join(".a.txt.part"));
        std::fs::write(&dest, b"old").unwrap();
        chmod(&dest, 0o444);
        if std::fs::OpenOptions::new().write(true).open(&dest).is_ok() {
            return; // running as root: nothing is read-only
        }

        assert_eq!(
            plan(&dest, &partial).await,
            ReplacePlan::InPlace { existed: true }
        );
        assert!(!partial.exists());
    }

    #[tokio::test]
    async fn an_unwritable_folder_is_written_in_place() {
        let dir = dir();
        let folder = dir.path().join("locked");
        std::fs::create_dir(&folder).unwrap();
        let (dest, partial) = (folder.join("a.txt"), folder.join(".a.txt.part"));
        std::fs::write(&dest, b"old").unwrap();
        chmod(&folder, 0o555);
        let root = std::fs::write(folder.join("probe"), b"").is_ok();

        let planned = plan(&dest, &partial).await;

        chmod(&folder, 0o755);
        if root {
            return; // running as root: every folder is writable
        }
        assert_eq!(planned, ReplacePlan::InPlace { existed: true });
        assert_eq!(std::fs::read(&dest).unwrap(), b"old");
    }

    #[tokio::test]
    async fn a_symlink_in_the_partials_place_is_never_written_through() {
        let dir = dir();
        let victim = dir.path().join("victim.txt");
        let (dest, partial) = (dir.path().join("a.txt"), dir.path().join(".a.txt.part"));
        std::fs::write(&victim, b"keep").unwrap();
        std::os::unix::fs::symlink(&victim, &partial).unwrap();

        assert_eq!(
            plan(&dest, &partial).await,
            ReplacePlan::InPlace { existed: false }
        );
        assert_eq!(std::fs::read(&victim).unwrap(), b"keep");
    }

    #[tokio::test]
    async fn replace_refuses_a_destination_that_became_a_symlink() {
        let dir = dir();
        let real = dir.path().join("real.txt");
        let (dest, partial) = (dir.path().join("link.txt"), dir.path().join(".link.part"));
        std::fs::write(&real, b"old").unwrap();
        std::os::unix::fs::symlink(&real, &dest).unwrap();
        std::fs::write(&partial, b"new").unwrap();

        let err = replace(&partial, &dest).await.unwrap_err();

        assert!(matches!(err, FileError::NotSupported), "{err:?}");
        assert_eq!(std::fs::read(&real).unwrap(), b"old");
        assert!(dest.is_symlink());
        assert!(partial.exists());
    }

    #[tokio::test]
    async fn replace_refuses_a_destination_with_another_hard_link() {
        let dir = dir();
        let (dest, partial) = (dir.path().join("a.txt"), dir.path().join(".a.txt.part"));
        let other = dir.path().join("other-name.txt");
        std::fs::write(&dest, b"old").unwrap();
        std::fs::hard_link(&dest, &other).unwrap();
        std::fs::write(&partial, b"new").unwrap();

        let err = replace(&partial, &dest).await.unwrap_err();

        assert!(matches!(err, FileError::NotSupported), "{err:?}");
        assert_eq!(std::fs::read(&other).unwrap(), b"old");
    }
}

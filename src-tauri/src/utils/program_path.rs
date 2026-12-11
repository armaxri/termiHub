//! The path that starts this termiHub again later (#7316).
//!
//! Normally that is the running executable. For an AppImage it is the
//! `.AppImage` file: the executable is a file of a mount that exists only
//! while the app runs (`/tmp/.mount_…/usr/bin/termihub`) and gets a new name
//! on every start, so a file-manager entry pointing at it stops working when
//! termiHub closes, and looks out of date on every start.

use std::path::{Path, PathBuf};

/// The program to register for "Open in termiHub", and to compare a recorded
/// registration against.
pub fn program_path() -> std::io::Result<PathBuf> {
    program_path_from(
        termihub_core::util::host_env::appimage_file(),
        std::env::current_exe(),
    )
}

/// [`program_path`] over given facts: the `.AppImage` file when the app runs
/// from one, the executable otherwise.
pub fn program_path_from(
    appimage: Option<&Path>,
    current_exe: std::io::Result<PathBuf>,
) -> std::io::Result<PathBuf> {
    match appimage {
        Some(file) => Ok(file.to_path_buf()),
        None => current_exe,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_appimage_registers_its_file_not_the_mounted_executable() {
        let mounted = PathBuf::from("/tmp/.mount_termiHabc123/usr/bin/termihub");
        let file = Path::new("/home/me/Apps/termiHub.AppImage");
        assert_eq!(
            program_path_from(Some(file), Ok(mounted)).unwrap(),
            file.to_path_buf()
        );
    }

    #[test]
    fn every_other_install_registers_its_executable() {
        let exe = PathBuf::from("/usr/bin/termihub");
        assert_eq!(program_path_from(None, Ok(exe.clone())).unwrap(), exe);
    }

    #[test]
    fn the_appimage_file_is_enough_when_the_executable_is_unknown() {
        let file = Path::new("/home/me/Apps/termiHub.AppImage");
        let unknown = Err(std::io::Error::other("no /proc"));
        assert_eq!(
            program_path_from(Some(file), unknown).unwrap(),
            file.to_path_buf()
        );
        assert!(program_path_from(None, Err(std::io::Error::other("no /proc"))).is_err());
    }

    #[test]
    fn the_test_process_is_its_own_program() {
        assert_eq!(program_path().unwrap(), std::env::current_exe().unwrap());
    }
}

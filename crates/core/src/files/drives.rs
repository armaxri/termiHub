//! The logical drives of the machine termiHub runs on (#7185).
//!
//! Windows has no common filesystem root: `C:`, `D:`, a USB stick and a mapped
//! network drive are separate trees. The local file browser lists them so the
//! user can reach another drive without typing its path. Other platforms reach
//! every volume from `/`, so [`list_local_drives`] is empty there.

use serde::{Deserialize, Serialize};

/// What kind of storage a drive letter maps to, from `GetDriveTypeW`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum DriveKind {
    /// A local disk (`DRIVE_FIXED`).
    Fixed,
    /// A USB stick, SD card or other removable medium (`DRIVE_REMOVABLE`).
    Removable,
    /// A mapped network share (`DRIVE_REMOTE`).
    Network,
    /// A CD/DVD drive (`DRIVE_CDROM`).
    Optical,
    /// A RAM disk (`DRIVE_RAMDISK`).
    RamDisk,
    /// Windows could not tell (`DRIVE_UNKNOWN`).
    Unknown,
}

/// The `GetDriveTypeW` result of a letter with no root directory (an unmounted
/// volume); such a letter is not listed.
pub const DRIVE_NO_ROOT_DIR: u32 = 1;

impl DriveKind {
    /// Map a `GetDriveTypeW` result to a kind, or `None` for a letter that
    /// has no root directory ([`DRIVE_NO_ROOT_DIR`]) and is not a drive.
    pub fn from_drive_type(drive_type: u32) -> Option<Self> {
        match drive_type {
            DRIVE_NO_ROOT_DIR => None,
            2 => Some(Self::Removable),
            3 => Some(Self::Fixed),
            4 => Some(Self::Network),
            5 => Some(Self::Optical),
            6 => Some(Self::RamDisk),
            _ => Some(Self::Unknown),
        }
    }

    /// Whether reading the volume label is cheap and safe. A network drive
    /// can block for seconds on a dead server, and an empty optical drive has
    /// no label, so neither is asked.
    pub fn reads_label(self) -> bool {
        matches!(self, Self::Fixed | Self::Removable | Self::RamDisk)
    }
}

/// One logical drive of the local machine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct LocalDrive {
    /// The drive's root in the file browser's internal form: `C:/`.
    pub path: String,
    /// The drive letter with its colon: `C:`.
    pub letter: String,
    /// The volume label (`Windows`, `USB-STICK`), when there is one and it
    /// was read; `None` for network and optical drives.
    pub label: Option<String>,
    /// What kind of storage it is.
    pub kind: DriveKind,
}

/// Build the drive list from a `GetLogicalDrives` bitmask (bit 0 = `A:`).
///
/// `probe` returns a letter's raw `GetDriveTypeW` result; `read_label` reads
/// a volume label and is only called for kinds where
/// [`DriveKind::reads_label`] holds. Both are seams so the mapping is tested
/// on every platform.
pub fn drives_from_mask(
    mask: u32,
    mut probe: impl FnMut(char) -> u32,
    mut read_label: impl FnMut(char) -> Option<String>,
) -> Vec<LocalDrive> {
    (0u8..26)
        .filter(|bit| mask & (1 << bit) != 0)
        .filter_map(|bit| {
            let letter = char::from(b'A' + bit);
            let kind = DriveKind::from_drive_type(probe(letter))?;
            let label = if kind.reads_label() {
                read_label(letter)
                    .map(|l| l.trim().to_string())
                    .filter(|l| !l.is_empty())
            } else {
                None
            };
            Some(LocalDrive {
                path: format!("{letter}:/"),
                letter: format!("{letter}:"),
                label,
                kind,
            })
        })
        .collect()
}

/// The machine's logical drives, `A:` to `Z:` (Windows only).
#[cfg(windows)]
pub fn list_local_drives() -> Vec<LocalDrive> {
    use windows_sys::Win32::Storage::FileSystem::{
        GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW,
    };

    fn root(letter: char) -> Vec<u16> {
        format!("{letter}:\\").encode_utf16().chain([0]).collect()
    }

    // SAFETY: no arguments; returns a bitmask (0 on failure, which lists nothing).
    let mask = unsafe { GetLogicalDrives() };
    drives_from_mask(
        mask,
        |letter| {
            let root = root(letter);
            // SAFETY: `root` is a NUL-terminated UTF-16 string that outlives the call.
            unsafe { GetDriveTypeW(root.as_ptr()) }
        },
        |letter| {
            let root = root(letter);
            let mut name = [0u16; 261];
            // SAFETY: `root` is NUL-terminated; `name` is a writable buffer of
            // the length passed; every other out-pointer is null (optional).
            let ok = unsafe {
                GetVolumeInformationW(
                    root.as_ptr(),
                    name.as_mut_ptr(),
                    name.len() as u32,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    0,
                )
            };
            if ok == 0 {
                return None;
            }
            let len = name.iter().position(|&c| c == 0).unwrap_or(name.len());
            Some(String::from_utf16_lossy(&name[..len]))
        },
    )
}

/// No drive letters outside Windows: every volume is reachable from `/`.
#[cfg(not(windows))]
pub fn list_local_drives() -> Vec<LocalDrive> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drive_type_maps_to_kind() {
        assert_eq!(DriveKind::from_drive_type(0), Some(DriveKind::Unknown));
        assert_eq!(DriveKind::from_drive_type(DRIVE_NO_ROOT_DIR), None);
        assert_eq!(DriveKind::from_drive_type(2), Some(DriveKind::Removable));
        assert_eq!(DriveKind::from_drive_type(3), Some(DriveKind::Fixed));
        assert_eq!(DriveKind::from_drive_type(4), Some(DriveKind::Network));
        assert_eq!(DriveKind::from_drive_type(5), Some(DriveKind::Optical));
        assert_eq!(DriveKind::from_drive_type(6), Some(DriveKind::RamDisk));
        assert_eq!(DriveKind::from_drive_type(99), Some(DriveKind::Unknown));
    }

    #[test]
    fn mask_lists_letters_in_order_with_kinds_and_labels() {
        // C: fixed, D: removable, F: no root dir, Z: network.
        let mask = (1 << 2) | (1 << 3) | (1 << 5) | (1 << 25);
        let mut labels_read = Vec::new();
        let drives = drives_from_mask(
            mask,
            |letter| match letter {
                'C' => 3,
                'D' => 2,
                'F' => DRIVE_NO_ROOT_DIR,
                'Z' => 4,
                other => panic!("unexpected probe of {other}"),
            },
            |letter| {
                labels_read.push(letter);
                match letter {
                    'C' => Some("Windows".to_string()),
                    'D' => Some("  ".to_string()),
                    _ => None,
                }
            },
        );
        assert_eq!(
            drives,
            vec![
                LocalDrive {
                    path: "C:/".to_string(),
                    letter: "C:".to_string(),
                    label: Some("Windows".to_string()),
                    kind: DriveKind::Fixed,
                },
                LocalDrive {
                    path: "D:/".to_string(),
                    letter: "D:".to_string(),
                    // A blank label is no label.
                    label: None,
                    kind: DriveKind::Removable,
                },
                LocalDrive {
                    path: "Z:/".to_string(),
                    letter: "Z:".to_string(),
                    label: None,
                    kind: DriveKind::Network,
                },
            ]
        );
        // The network drive's label is never read (it can block).
        assert_eq!(labels_read, vec!['C', 'D']);
    }

    #[test]
    fn empty_mask_lists_nothing() {
        let drives = drives_from_mask(0, |_| panic!("no probe"), |_| panic!("no label"));
        assert!(drives.is_empty());
    }

    #[test]
    fn drive_serializes_camel_case() {
        let drive = LocalDrive {
            path: "E:/".to_string(),
            letter: "E:".to_string(),
            label: None,
            kind: DriveKind::RamDisk,
        };
        assert_eq!(
            serde_json::to_value(&drive).unwrap(),
            serde_json::json!({"path": "E:/", "letter": "E:", "label": null, "kind": "ramDisk"})
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn no_drives_outside_windows() {
        assert!(list_local_drives().is_empty());
    }

    /// The system drive is always listed, as a fixed disk (Windows only).
    #[cfg(windows)]
    #[test]
    fn lists_the_system_drive() {
        let system = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".to_string());
        let drives = list_local_drives();
        let found = drives
            .iter()
            .find(|d| d.letter.eq_ignore_ascii_case(&system))
            .unwrap_or_else(|| panic!("{system} missing from {drives:?}"));
        assert_eq!(found.kind, DriveKind::Fixed);
        assert!(found.path.ends_with(":/"));
    }
}

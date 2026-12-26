//! Free space before a transfer starts (#9135).
//!
//! A large download into a nearly full disk used to run to ~95 % and then
//! fail, leaving a hidden partial that kept the disk full. A transfer whose
//! size is known checks the destination's free space first and refuses up
//! front when the rest of the file cannot fit ([`shortfall`]): on this
//! computer through the OS ([`local_available`]), on an SFTP server through
//! `statvfs@openssh.com` where the server offers it. An unknown size or an
//! unknown amount of free space never refuses.

use std::path::Path;

/// The space a transfer needs and the space its destination has, when the
/// one is more than the other.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SpaceShortfall {
    /// Bytes the rest of the transfer still has to write.
    pub needed: u64,
    /// Bytes free for this user on the destination's filesystem.
    pub available: u64,
}

impl SpaceShortfall {
    /// The refusal in plain words, naming `place` ("this computer", "the
    /// server"): "Not enough space on this computer: 700.0 MB needed,
    /// 420.0 MB free".
    pub fn message(&self, place: &str) -> String {
        format!(
            "Not enough space on {place}: {} needed, {} free",
            format_bytes(self.needed),
            format_bytes(self.available)
        )
    }
}

/// The shortfall of writing `needed` more bytes where `available` are free:
/// `None` when it fits, or when the free space is unknown. Pure.
pub fn shortfall(needed: u64, available: Option<u64>) -> Option<SpaceShortfall> {
    let available = available?;
    (needed > available).then_some(SpaceShortfall { needed, available })
}

/// Bytes as the transfer queue shows them (binary units, one decimal past
/// bytes), so the refusal reads like the row's own byte counts. Pure.
pub fn format_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    if bytes < 1024 {
        return format!("{bytes} B");
    }
    let mut value = bytes as f64;
    let mut unit = 0;
    while value >= 1024.0 && unit < UNITS.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    format!("{value:.1} {}", UNITS[unit])
}

/// Bytes free for this user on the filesystem that holds `path`, or `None`
/// when the OS does not say. `path` need not exist: its nearest existing
/// ancestor is asked, so a download's partial that is not created yet is
/// asked about through its folder. Blocking.
pub fn local_available(path: &Path) -> Option<u64> {
    let mut at = path;
    loop {
        if at.exists() {
            return os_available(at);
        }
        at = at.parent()?;
        if at.as_os_str().is_empty() {
            at = Path::new(".");
        }
    }
}

/// [`local_available`] off the async runtime.
pub async fn local_available_async(path: &Path) -> Option<u64> {
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || local_available(&path))
        .await
        .ok()
        .flatten()
}

#[cfg(unix)]
fn os_available(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c_path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut stat = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: `c_path` is a valid NUL-terminated string and `stat` points at
    // writable memory of the right size; `statvfs` fills it on success.
    let rc = unsafe { libc::statvfs(c_path.as_ptr(), stat.as_mut_ptr()) };
    if rc != 0 {
        return None;
    }
    // SAFETY: `statvfs` returned 0, so it initialized `stat`.
    let stat = unsafe { stat.assume_init() };
    // The field widths differ between platforms.
    #[allow(clippy::unnecessary_cast, clippy::useless_conversion)]
    let unit = if stat.f_frsize > 0 {
        u64::from(stat.f_frsize as u64)
    } else {
        u64::from(stat.f_bsize as u64)
    };
    #[allow(clippy::unnecessary_cast, clippy::useless_conversion)]
    let blocks = u64::from(stat.f_bavail as u64);
    Some(blocks.saturating_mul(unit))
}

#[cfg(windows)]
fn os_available(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut available: u64 = 0;
    // SAFETY: `wide` is NUL-terminated; the out pointers are valid or null.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(available)
}

#[cfg(not(any(unix, windows)))]
fn os_available(_path: &Path) -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_transfer_that_does_not_fit_is_short() {
        assert_eq!(
            shortfall(700, Some(420)),
            Some(SpaceShortfall {
                needed: 700,
                available: 420
            })
        );
    }

    #[test]
    fn a_transfer_that_fits_or_an_unknown_free_space_is_not_short() {
        assert_eq!(shortfall(420, Some(420)), None);
        assert_eq!(shortfall(1, Some(420)), None);
        assert_eq!(shortfall(u64::MAX, None), None);
    }

    #[test]
    fn the_refusal_names_both_sizes() {
        let short = SpaceShortfall {
            needed: 700 * 1024 * 1024,
            available: 420 * 1024 * 1024,
        };
        assert_eq!(
            short.message("this computer"),
            "Not enough space on this computer: 700.0 MB needed, 420.0 MB free"
        );
    }

    #[test]
    fn bytes_read_like_the_queue_rows() {
        assert_eq!(format_bytes(0), "0 B");
        assert_eq!(format_bytes(1023), "1023 B");
        assert_eq!(format_bytes(1024), "1.0 KB");
        assert_eq!(format_bytes(5 * 1024 * 1024), "5.0 MB");
        assert_eq!(format_bytes(3 * 1024 * 1024 * 1024 / 2), "1.5 GB");
    }

    #[test]
    fn the_local_free_space_of_a_missing_file_is_its_folders() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("not-yet").join(".x.part");
        let free = local_available(&missing);
        assert!(free.is_some(), "the OS reports the folder's free space");
        assert_eq!(free, local_available(dir.path()));
    }
}

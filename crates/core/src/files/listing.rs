//! The size contract of a folder listing (#7724).
//!
//! An agent answers `connection.files.list` in **one** JSON-RPC line, and the
//! session daemon answers a `FileOp::List` in one frame. Both are capped at
//! 16 MiB ([`MAX_LINE_LEN`](crate::ipc::ndjson::MAX_LINE_LEN)), and a reply
//! line over the desktop's cap drops the whole agent connection. So a listing
//! carries at most [`MAX_LISTING_ENTRIES`] entries and at most
//! [`MAX_LISTING_BYTES`] of serialized entries; a larger folder is refused
//! with [`listing_too_large`], which every peer classifies as
//! [`FileErrorKind::TooLarge`](crate::errors::FileErrorKind::TooLarge).
//!
//! The SFTP listing applies the same bound, so a folder lists the same way
//! whether it is browsed directly or through an agent.

use std::io;

use super::FileEntry;
use crate::errors::FileError;

/// The most entries one folder listing carries.
pub const MAX_LISTING_ENTRIES: usize = 50_000;

/// The most bytes of serialized entries one folder listing carries: 12 MiB,
/// which leaves room under the 16 MiB line and frame caps for the envelope.
pub const MAX_LISTING_BYTES: usize = 12 * 1024 * 1024;

/// The refusal of a folder of `entries` entries that one listing cannot
/// carry. Its kind is [`TooLarge`](crate::errors::FileErrorKind::TooLarge),
/// so it keeps its cause across the agent link and the daemon socket.
pub fn listing_too_large(entries: usize) -> FileError {
    FileError::Io(io::Error::new(
        io::ErrorKind::FileTooLarge,
        format!(
            "folder too large to list: {entries} entries; a listing carries at most \
             {MAX_LISTING_ENTRIES} entries ({} MiB)",
            MAX_LISTING_BYTES / (1024 * 1024)
        ),
    ))
}

/// Refuse a folder of `count` entries over [`MAX_LISTING_ENTRIES`], before
/// any per-entry work.
pub fn check_listing_count(count: usize) -> Result<(), FileError> {
    if count > MAX_LISTING_ENTRIES {
        Err(listing_too_large(count))
    } else {
        Ok(())
    }
}

/// Refuse a listing over [`MAX_LISTING_ENTRIES`] entries or
/// [`MAX_LISTING_BYTES`] serialized bytes.
pub fn check_listing(entries: &[FileEntry]) -> Result<(), FileError> {
    check_listing_count(entries.len())?;
    let mut counter = ByteCounter(0);
    for entry in entries {
        // One separating comma per entry, then the entry's own JSON.
        counter.0 += 1;
        serde_json::to_writer(&mut counter, entry)
            .map_err(|e| FileError::OperationFailed(format!("listing not serializable: {e}")))?;
        if counter.0 > MAX_LISTING_BYTES {
            return Err(listing_too_large(entries.len()));
        }
    }
    Ok(())
}

/// An [`io::Write`] that only counts the bytes written to it.
struct ByteCounter(usize);

impl io::Write for ByteCounter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0 += buf.len();
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::errors::FileErrorKind;

    fn entries(count: usize, name_len: usize) -> Vec<FileEntry> {
        let pad = "n".repeat(name_len);
        (0..count)
            .map(|i| FileEntry {
                name: format!("{pad}{i}"),
                path: format!("/d/{pad}{i}"),
                ..FileEntry::default()
            })
            .collect()
    }

    #[test]
    fn an_ordinary_listing_passes() {
        assert!(check_listing(&entries(1_000, 20)).is_ok());
        assert!(check_listing(&entries(MAX_LISTING_ENTRIES, 0)).is_ok());
    }

    #[test]
    fn a_listing_over_the_entry_cap_is_too_large() {
        let err = check_listing(&entries(MAX_LISTING_ENTRIES + 1, 0)).unwrap_err();
        assert_eq!(err.kind(), FileErrorKind::TooLarge);
        assert!(
            err.detail().starts_with("folder too large to list"),
            "{err}"
        );
        assert!(check_listing_count(MAX_LISTING_ENTRIES + 1).is_err());
        assert!(check_listing_count(MAX_LISTING_ENTRIES).is_ok());
    }

    #[test]
    fn a_listing_over_the_byte_cap_is_too_large() {
        // 4,000 entries of ~8 KiB each: under the entry cap, over the bytes.
        let err = check_listing(&entries(4_000, 4_000)).unwrap_err();
        assert_eq!(err.kind(), FileErrorKind::TooLarge);
    }

    #[test]
    fn the_refusal_keeps_its_kind_across_a_wire_rebuild() {
        let err = listing_too_large(70_000);
        let rebuilt = FileError::from_kind(err.kind(), err.detail());
        assert_eq!(rebuilt.kind(), FileErrorKind::TooLarge);
        assert!(rebuilt.detail().contains("70000 entries"));
    }
}

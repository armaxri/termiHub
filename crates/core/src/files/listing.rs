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

    // ── paged listings (#7736) ──────────────────────────────────────

    /// The serialized size of a page's entries, as one reply carries them.
    fn page_bytes(page: &ListPage) -> usize {
        serde_json::to_string(&page.entries).unwrap().len()
    }

    /// Walk every page of `all` from the first, as a client follows the cursor.
    fn walk(all: &[FileEntry], limit: Option<u32>) -> Vec<ListPage> {
        let mut pages = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let request = PageRequest::parse(cursor.as_deref(), limit).unwrap();
            let page = page_of_listing(all.to_vec(), request).unwrap();
            cursor = page.next_cursor.clone();
            pages.push(page);
            if cursor.is_none() {
                return pages;
            }
            assert!(pages.len() < 1_000, "the cursor never ends");
        }
    }

    #[test]
    fn a_folder_of_120k_entries_lists_completely_across_pages() {
        let all = entries(120_000, 0);
        let pages = walk(&all, None);
        assert!(pages.len() >= 3, "{} pages", pages.len());
        for page in &pages {
            assert!(page.entries.len() <= MAX_LISTING_ENTRIES);
            assert!(page_bytes(page) <= MAX_LISTING_BYTES);
        }
        let listed: Vec<&str> = pages
            .iter()
            .flat_map(|p| p.entries.iter().map(|e| e.name.as_str()))
            .collect();
        let expected: Vec<&str> = all.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(listed, expected);
    }

    #[test]
    fn a_page_honours_a_smaller_limit_and_the_byte_bound() {
        let pages = walk(&entries(25, 0), Some(10));
        let sizes: Vec<usize> = pages.iter().map(|p| p.entries.len()).collect();
        assert_eq!(sizes, [10, 10, 5]);

        // 4,000 entries of ~8 KiB: the byte bound cuts the page short, and
        // the cursor resumes right after the last entry it kept.
        let long = entries(4_000, 4_000);
        let pages = walk(&long, None);
        assert!(pages.len() >= 2);
        for page in &pages {
            assert!(page_bytes(page) <= MAX_LISTING_BYTES);
        }
        assert_eq!(pages.iter().map(|p| p.entries.len()).sum::<usize>(), 4_000);
    }

    #[test]
    fn a_folder_that_fits_one_page_has_no_cursor() {
        let page = page_of_listing(entries(3, 0), PageRequest::first()).unwrap();
        assert_eq!(page.entries.len(), 3);
        assert_eq!(page.next_cursor, None);
        assert_eq!(single_listing(page).unwrap().len(), 3);
    }

    #[test]
    fn a_whole_listing_request_refuses_a_folder_with_more_pages() {
        let page = page_of_listing(entries(MAX_LISTING_ENTRIES + 1, 0), PageRequest::first())
            .unwrap();
        assert!(page.next_cursor.is_some());
        let err = single_listing(page).unwrap_err();
        assert_eq!(err.kind(), FileErrorKind::TooLarge);
    }

    #[test]
    fn a_cursor_past_the_end_is_an_empty_last_page_and_a_bad_cursor_is_refused() {
        let request = PageRequest::parse(Some("99"), Some(10)).unwrap();
        let page = page_of_listing(entries(5, 0), request).unwrap();
        assert!(page.entries.is_empty());
        assert_eq!(page.next_cursor, None);

        assert!(PageRequest::parse(Some("not-a-cursor"), None).is_err());
        // A limit of zero still makes progress; a limit over the bound is cut.
        assert_eq!(PageRequest::parse(None, Some(0)).unwrap().limit, 1);
        assert_eq!(
            PageRequest::parse(None, Some(u32::MAX)).unwrap().limit,
            MAX_LISTING_ENTRIES
        );
    }
}


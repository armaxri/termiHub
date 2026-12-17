//! The SFTP listing bound (#7724), against an in-process SFTP server on a
//! duplex stream: a folder with more entries than one listing may carry is
//! refused before any per-link `readlink`, and an ordinary folder still lists
//! every entry with its link targets.

// Test-support code: a poisoned lock is a bug in the test.
#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use russh_sftp::protocol::{File, FileAttributes, Handle, Name, StatusCode, Version};

use super::*;

/// Plain files in `/big`: more than any listing may carry.
const BIG: usize = 120_000;
/// Rows per `readdir` answer, as a real server pages a large folder.
const PAGE: usize = 2_000;

fn file_attrs() -> FileAttributes {
    FileAttributes {
        permissions: Some(0o100_644),
        size: Some(1),
        mtime: Some(1_762_862_400),
        ..FileAttributes::default()
    }
}

fn link_attrs() -> FileAttributes {
    FileAttributes {
        permissions: Some(0o120_777),
        ..file_attrs()
    }
}

/// The rows of a folder: `/big` holds [`BIG`] files, `/links` two files and
/// five links (`l0` … `l4`, pointing at `/target/<n>`).
fn rows(dir: &str) -> Vec<File> {
    match dir {
        "/big" => (0..BIG)
            .map(|i| File::new(format!("f{i:06}"), file_attrs()))
            .collect(),
        "/links" => {
            let mut rows = vec![
                File::new("a.txt", file_attrs()),
                File::new("b.txt", file_attrs()),
            ];
            rows.extend((0..5).map(|i| File::new(format!("l{i}"), link_attrs())));
            rows
        }
        _ => Vec::new(),
    }
}

struct Handler {
    /// Each open directory handle: its rows still to send.
    open: HashMap<String, Vec<File>>,
    next: u64,
    readlinks: Arc<AtomicUsize>,
    readdirs: Arc<AtomicUsize>,
}

impl russh_sftp::server::Handler for Handler {
    type Error = StatusCode;

    fn unimplemented(&self) -> Self::Error {
        StatusCode::OpUnsupported
    }

    async fn init(
        &mut self,
        _version: u32,
        _extensions: HashMap<String, String>,
    ) -> Result<Version, Self::Error> {
        Ok(Version::new())
    }

    async fn opendir(
        &mut self,
        id: u32,
        path: russh_sftp::protocol::SftpString,
    ) -> Result<Handle, Self::Error> {
        let path = path.to_string_lossy().into_owned();
        self.next += 1;
        let handle = self.next.to_string();
        self.open.insert(handle.clone(), rows(&path));
        Ok(Handle {
            id,
            handle: handle.into(),
        })
    }

    async fn readdir(
        &mut self,
        id: u32,
        handle: russh_sftp::protocol::SftpHandle,
    ) -> Result<Name, Self::Error> {
        let handle = String::from_utf8_lossy(handle.as_bytes()).into_owned();
        self.readdirs.fetch_add(1, Ordering::SeqCst);
        let left = self.open.get_mut(&handle).ok_or(StatusCode::Failure)?;
        if left.is_empty() {
            return Err(StatusCode::Eof);
        }
        let take = left.len().min(PAGE);
        let files = left.drain(..take).collect();
        Ok(Name { id, files })
    }

    async fn readlink(
        &mut self,
        id: u32,
        path: russh_sftp::protocol::SftpString,
    ) -> Result<Name, Self::Error> {
        let path = path.to_string_lossy().into_owned();
        self.readlinks.fetch_add(1, Ordering::SeqCst);
        let n = path.rsplit('l').next().unwrap_or_default().to_string();
        Ok(Name {
            id,
            files: vec![File::dummy(format!("/target/{n}"))],
        })
    }

    async fn close(
        &mut self,
        id: u32,
        handle: russh_sftp::protocol::SftpHandle,
    ) -> Result<russh_sftp::protocol::Status, Self::Error> {
        let handle = String::from_utf8_lossy(handle.as_bytes()).into_owned();
        self.open.remove(&handle);
        Ok(russh_sftp::protocol::Status {
            id,
            status_code: StatusCode::Ok,
            error_message: "Ok".into(),
            language_tag: "en-US".into(),
        })
    }
}

/// Request counters of one in-process server.
#[derive(Clone, Default)]
struct Counters {
    readlinks: Arc<AtomicUsize>,
    readdirs: Arc<AtomicUsize>,
}

/// Serve an in-process server on a fresh duplex stream; the client end.
async fn serve(counters: &Counters) -> tokio::io::DuplexStream {
    let (client, server) = tokio::io::duplex(1 << 20);
    russh_sftp::server::run(
        server,
        Handler {
            open: HashMap::new(),
            next: 0,
            readlinks: counters.readlinks.clone(),
            readdirs: counters.readdirs.clone(),
        },
    )
    .await;
    client
}

/// A client session on an in-process server, and its `readlink` count.
async fn session() -> (RusshSftp, Arc<AtomicUsize>) {
    let counters = Counters::default();
    let client = serve(&counters).await;
    (RusshSftp::new(client).await.unwrap(), counters.readlinks)
}

/// A raw client session on an in-process server, for paged listings
/// (#7736), and the server's request counters.
async fn raw_session() -> (RawSftp, Counters) {
    let counters = Counters::default();
    let raw = RawSftp::new(serve(&counters).await);
    raw.init().await.unwrap();
    (raw, counters)
}

/// A folder with more entries than one listing may carry is refused, and no
/// per-link lookup runs for it (#7724).
#[tokio::test]
async fn a_folder_over_the_listing_bound_is_refused() {
    let (sftp, readlinks) = session().await;
    let listed = list_dir(&sftp, &"/big".into()).await;
    assert!(listed.is_err(), "listed {} entries", listed.unwrap().len());
    assert_eq!(readlinks.load(Ordering::SeqCst), 0);
}

/// An ordinary folder still lists every entry, in order, each link with its
/// target (#7724).
#[tokio::test]
async fn an_ordinary_folder_lists_every_entry_with_its_link_targets() {
    let (sftp, readlinks) = session().await;
    let listed = list_dir(&sftp, &"/links".into()).await.unwrap();
    let names: Vec<&str> = listed.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(names, ["a.txt", "b.txt", "l0", "l1", "l2", "l3", "l4"]);
    for (i, entry) in listed[2..].iter().enumerate() {
        assert!(entry.is_symlink);
        assert_eq!(
            entry.symlink_target.as_deref(),
            Some(&*format!("/target/{i}"))
        );
    }
    assert_eq!(listed[0].symlink_target, None);
    assert_eq!(readlinks.load(Ordering::SeqCst), 5);
}

// ── paged listings (#7736) ────────────────────────────────────────

/// A folder of 120,000 entries lists completely across pages, in the
/// server's order, and no page passes the entry or byte bound of one reply.
#[tokio::test]
async fn a_folder_of_120k_entries_lists_completely_across_pages() {
    let (raw, _) = raw_session().await;
    let mut names = Vec::new();
    let mut cursor: Option<String> = None;
    let mut pages = 0;
    loop {
        let request = PageRequest::parse(cursor.as_deref(), None).unwrap();
        let page = list_dir_page(&raw, &"/big".into(), request).await.unwrap();
        pages += 1;
        assert!(page.entries.len() <= crate::files::MAX_LISTING_ENTRIES);
        let line = serde_json::to_string(&page.entries).unwrap();
        assert!(line.len() <= crate::files::MAX_LISTING_BYTES);
        names.extend(page.entries.into_iter().map(|e| e.name));
        cursor = page.next_cursor;
        if cursor.is_none() {
            break;
        }
        assert!(pages < 100, "the cursor never ends");
    }
    assert!(pages >= 3, "{pages} pages");
    let expected: Vec<String> = (0..BIG).map(|i| format!("f{i:06}")).collect();
    assert_eq!(names, expected);
}

/// A page stops reading the folder once it is full: the first page of a
/// 120,000-entry folder never fetches the whole raw listing (#7736).
#[tokio::test]
async fn a_page_stops_reading_once_it_is_full() {
    let (raw, counters) = raw_session().await;
    let request = PageRequest::parse(None, Some(5_000)).unwrap();
    let page = list_dir_page(&raw, &"/big".into(), request).await.unwrap();
    assert_eq!(page.entries.len(), 5_000);
    assert_eq!(page.next_cursor.as_deref(), Some("5000"));
    let readdirs = counters.readdirs.load(Ordering::SeqCst);
    assert!(readdirs <= 5_000 / PAGE + 1, "{readdirs} readdir requests");
}

/// A whole-folder listing on the raw channel refuses a folder over the
/// bound after reading only up to the bound, not the whole folder (#7736).
#[tokio::test]
async fn a_whole_listing_stops_at_the_bound() {
    let (raw, counters) = raw_session().await;
    let listed = list_dir_raw(&raw, &"/big".into()).await;
    match listed {
        Err(ListDirError::TooLarge(e)) => {
            assert_eq!(e.kind(), crate::errors::FileErrorKind::TooLarge);
        }
        other => panic!("unexpected: {other:?}"),
    }
    let readdirs = counters.readdirs.load(Ordering::SeqCst);
    assert!(
        readdirs <= crate::files::MAX_LISTING_ENTRIES / PAGE + 2,
        "{readdirs} readdir requests"
    );
    assert_eq!(counters.readlinks.load(Ordering::SeqCst), 0);
}

/// A page resolves the link targets of its own rows, and an ordinary folder
/// lists whole with no cursor.
#[tokio::test]
async fn a_page_resolves_its_link_targets() {
    let (raw, counters) = raw_session().await;
    let page = list_dir_page(&raw, &"/links".into(), PageRequest::first())
        .await
        .unwrap();
    let names: Vec<&str> = page.entries.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(names, ["a.txt", "b.txt", "l0", "l1", "l2", "l3", "l4"]);
    assert_eq!(page.next_cursor, None);
    assert_eq!(page.entries[3].symlink_target.as_deref(), Some("/target/1"));
    assert_eq!(counters.readlinks.load(Ordering::SeqCst), 5);

    // A page that starts mid-folder resolves only its own links.
    let request = PageRequest::parse(Some("5"), None).unwrap();
    let page = list_dir_page(&raw, &"/links".into(), request)
        .await
        .unwrap();
    let names: Vec<&str> = page.entries.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(names, ["l3", "l4"]);
    assert_eq!(counters.readlinks.load(Ordering::SeqCst), 7);
}

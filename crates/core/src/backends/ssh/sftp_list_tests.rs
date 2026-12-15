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

    async fn opendir(&mut self, id: u32, path: String) -> Result<Handle, Self::Error> {
        self.next += 1;
        let handle = self.next.to_string();
        self.open.insert(handle.clone(), rows(&path));
        Ok(Handle { id, handle })
    }

    async fn readdir(&mut self, id: u32, handle: String) -> Result<Name, Self::Error> {
        let left = self.open.get_mut(&handle).ok_or(StatusCode::Failure)?;
        if left.is_empty() {
            return Err(StatusCode::Eof);
        }
        let take = left.len().min(PAGE);
        let files = left.drain(..take).collect();
        Ok(Name { id, files })
    }

    async fn readlink(&mut self, id: u32, path: String) -> Result<Name, Self::Error> {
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
        handle: String,
    ) -> Result<russh_sftp::protocol::Status, Self::Error> {
        self.open.remove(&handle);
        Ok(russh_sftp::protocol::Status {
            id,
            status_code: StatusCode::Ok,
            error_message: "Ok".into(),
            language_tag: "en-US".into(),
        })
    }
}

/// A client session on an in-process server, and its `readlink` count.
async fn session() -> (RusshSftp, Arc<AtomicUsize>) {
    let (client, server) = tokio::io::duplex(1 << 20);
    let readlinks = Arc::new(AtomicUsize::new(0));
    russh_sftp::server::run(
        server,
        Handler {
            open: HashMap::new(),
            next: 0,
            readlinks: readlinks.clone(),
        },
    )
    .await;
    (RusshSftp::new(client).await.unwrap(), readlinks)
}

/// A folder with more entries than one listing may carry is refused, and no
/// per-link lookup runs for it (#7724).
#[tokio::test]
async fn a_folder_over_the_listing_bound_is_refused() {
    let (sftp, readlinks) = session().await;
    let listed = list_dir(&sftp, "/big").await;
    assert!(listed.is_err(), "listed {} entries", listed.unwrap().len());
    assert_eq!(readlinks.load(Ordering::SeqCst), 0);
}

/// An ordinary folder still lists every entry, in order, each link with its
/// target (#7724).
#[tokio::test]
async fn an_ordinary_folder_lists_every_entry_with_its_link_targets() {
    let (sftp, readlinks) = session().await;
    let listed = list_dir(&sftp, "/links").await.unwrap();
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

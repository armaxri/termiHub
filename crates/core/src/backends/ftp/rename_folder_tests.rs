//! Moving a folder onto a folder of the same name over FTP (#9154), against
//! the in-process mock server, which answers `RNTO` as a POSIX server's
//! `rename(2)` does.
//!
//! The file browser moves within one session with a single `RNFR`/`RNTO`
//! and nothing else: onto a folder that holds files the server refuses, so
//! the move neither merges nor replaces, and the error reaches the caller.

use super::file_browser::FtpFileBrowser;
use super::mock_server::{MockFtpOptions, MockFtpServer};
use crate::files::FileBrowser;

const MOVED: &str = "/srv/a/projects";
const EXISTING: &str = "/srv/b/projects";
const MTIME: &str = "20240101000000";

/// A server with [`MOVED`] holding `new.txt` and [`EXISTING`] holding
/// `old.txt`. It renames over files, so only the folder rule refuses.
async fn serve() -> (MockFtpServer, FtpFileBrowser) {
    let server = MockFtpServer::start(MockFtpOptions {
        rename_overwrites: true,
        ..MockFtpOptions::default()
    })
    .await;
    for dir in ["/srv", "/srv/a", "/srv/b", MOVED, EXISTING] {
        server.put_dir(dir, dir);
    }
    server.put(&format!("{MOVED}/new.txt"), b"new", MTIME);
    server.put(&format!("{EXISTING}/old.txt"), b"old", MTIME);
    let browser = FtpFileBrowser::new(server.config());
    (server, browser)
}

#[tokio::test]
async fn moving_a_folder_onto_a_folder_that_holds_files_fails() {
    let (server, browser) = serve().await;

    browser
        .rename(MOVED, EXISTING)
        .await
        .expect_err("the existing folder is neither replaced nor merged into");

    assert!(server.has_dir(MOVED), "the moved folder stays");
    assert!(server.has_dir(EXISTING), "the existing folder stays");
    assert_eq!(
        server.get(&format!("{MOVED}/new.txt")),
        Some(b"new".to_vec())
    );
    assert_eq!(
        server.get(&format!("{EXISTING}/old.txt")),
        Some(b"old".to_vec())
    );
    assert_eq!(
        server.get(&format!("{EXISTING}/new.txt")),
        None,
        "nothing is merged"
    );
    assert!(server.renames().is_empty());
}

#[tokio::test]
async fn moving_a_file_onto_a_folder_fails() {
    let (server, browser) = serve().await;
    server.put("/srv/a/notes", b"file", MTIME);
    server.put_dir("/srv/b/notes", "/srv/b/notes");

    browser
        .rename("/srv/a/notes", "/srv/b/notes")
        .await
        .expect_err("a folder is not replaced by a file");

    assert_eq!(server.get("/srv/a/notes"), Some(b"file".to_vec()));
    assert!(server.has_dir("/srv/b/notes"));
}

#[tokio::test]
async fn moving_a_folder_onto_a_free_name_takes_its_files() {
    let (server, browser) = serve().await;

    browser
        .rename(MOVED, "/srv/b/renamed")
        .await
        .expect("a free name takes the folder");

    assert!(server.has_dir("/srv/b/renamed"));
    assert_eq!(server.get("/srv/b/renamed/new.txt"), Some(b"new".to_vec()));
}

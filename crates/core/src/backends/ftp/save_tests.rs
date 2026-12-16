//! The FTP editor save (#7740) against the in-process mock server: where the
//! server renames over a file and lets us read and set its mode, a save
//! writes a hidden partial and moves it over the file, so a save cut off
//! half-way leaves the old file whole. Everywhere else it writes in place.

use super::file_browser::FtpFileBrowser;
use super::mock_server::{MockFtpOptions, MockFtpServer, MockMeta};
use crate::files::FileBrowser;

const FILE: &str = "/srv/app.conf";
const OLD: &[u8] = b"the old contents of the file";
const NEW: &[u8] = b"the new contents, a little longer than the old ones";

/// A server that renames over files, reports modes both ways and sets them.
fn capable() -> MockFtpOptions {
    MockFtpOptions {
        rename_overwrites: true,
        mlst: true,
        list: true,
        site_chmod: true,
        ..MockFtpOptions::default()
    }
}

async fn serve(options: MockFtpOptions, meta: MockMeta) -> (MockFtpServer, FtpFileBrowser) {
    let server = MockFtpServer::start(options).await;
    server.put_with(FILE, OLD, meta);
    let browser = FtpFileBrowser::new(server.config());
    (server, browser)
}

fn mode(mode: u32) -> MockMeta {
    MockMeta {
        mode,
        ..MockMeta::default()
    }
}

/// No partial is left behind.
fn assert_no_partial(server: &MockFtpServer) {
    let left: Vec<_> = server
        .paths()
        .into_iter()
        .filter(|p| p.contains(".termihub-"))
        .collect();
    assert!(left.is_empty(), "left behind: {left:?}");
}

/// The save went straight into the file.
fn assert_in_place(server: &MockFtpServer) {
    assert_eq!(server.get(FILE).as_deref(), Some(NEW));
    assert!(server.renames().is_empty(), "{:?}", server.renames());
    let last = server.transfers().pop().expect("a STOR");
    assert_eq!((last.command, last.path.as_str()), ("STOR", FILE));
    assert_no_partial(server);
}

#[tokio::test]
async fn a_save_cut_off_half_way_leaves_the_old_file_whole() {
    let (server, browser) = serve(capable(), mode(0o640)).await;
    server.fail_stor(true);
    browser
        .write_file(FILE, NEW)
        .await
        .expect_err("the upload was cut off");
    assert_eq!(server.get(FILE).as_deref(), Some(OLD));
    assert_eq!(server.mode(FILE), Some(0o640));
    assert_no_partial(&server);
}

#[tokio::test]
async fn a_save_moves_the_partial_over_the_file_and_keeps_its_mode() {
    let (server, browser) = serve(capable(), mode(0o750)).await;
    browser.write_file(FILE, NEW).await.expect("save");
    assert_eq!(server.get(FILE).as_deref(), Some(NEW));
    assert_eq!(server.mode(FILE), Some(0o750));
    let renames = server.renames();
    assert_eq!(renames.len(), 1, "{renames:?}");
    assert!(renames[0].0.starts_with("/srv/.app.conf."), "{renames:?}");
    assert_eq!(renames[0].1, FILE);
    assert_no_partial(&server);
}

#[tokio::test]
async fn a_new_file_is_moved_into_place_too() {
    let server = MockFtpServer::start(capable()).await;
    let browser = FtpFileBrowser::new(server.config());
    browser.write_file(FILE, NEW).await.expect("save");
    assert_eq!(server.get(FILE).as_deref(), Some(NEW));
    assert_eq!(server.renames().len(), 1, "{:?}", server.renames());
    assert_no_partial(&server);
}

#[tokio::test]
async fn a_server_that_will_not_rename_over_a_file_saves_in_place() {
    let options = MockFtpOptions {
        rename_overwrites: false,
        ..capable()
    };
    let (server, browser) = serve(options, mode(0o640)).await;
    browser.write_file(FILE, NEW).await.expect("save");
    assert_in_place(&server);
    assert_eq!(server.mode(FILE), Some(0o640));
}

/// A rename would replace the link, not the file it points at. Either
/// listing tells it apart.
#[tokio::test]
async fn a_symbolic_link_is_saved_in_place() {
    for (mlst, list) in [(true, false), (false, true)] {
        let options = MockFtpOptions {
            mlst,
            list,
            ..capable()
        };
        let meta = MockMeta {
            mode: 0o777,
            symlink: true,
            ..MockMeta::default()
        };
        let (server, browser) = serve(options, meta).await;
        browser.write_file(FILE, NEW).await.expect("save");
        assert_in_place(&server);
    }
}

/// A rename would split the file from its other names.
#[tokio::test]
async fn a_file_with_another_hard_link_is_saved_in_place() {
    let meta = MockMeta {
        links: 2,
        ..MockMeta::default()
    };
    let (server, browser) = serve(capable(), meta).await;
    browser.write_file(FILE, NEW).await.expect("save");
    assert_in_place(&server);
}

/// Without the mode, or a way to set it, a rename could drop an executable
/// bit.
#[tokio::test]
async fn a_file_whose_mode_cannot_be_read_or_kept_is_saved_in_place() {
    let unreadable = MockFtpOptions {
        mlst: false,
        list: false,
        ..capable()
    };
    let unsettable = MockFtpOptions {
        site_chmod: false,
        ..capable()
    };
    for options in [unreadable, unsettable] {
        let (server, browser) = serve(options, mode(0o755)).await;
        browser.write_file(FILE, NEW).await.expect("save");
        assert_in_place(&server);
        assert_eq!(server.mode(FILE), Some(0o755));
    }
}

/// A file its owner may not write keeps its write protection: the in-place
/// write is refused as before, not got around by a rename.
#[tokio::test]
async fn a_write_protected_file_is_not_renamed_over() {
    let (server, browser) = serve(capable(), mode(0o444)).await;
    let _ = browser.write_file(FILE, NEW).await;
    assert!(server.renames().is_empty(), "{:?}", server.renames());
    assert_no_partial(&server);
}

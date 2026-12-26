//! The conflict question's replace preview over FTP (#9214) reads what the
//! server answered to an earlier upload's rename probe, and never connects.

use super::*;
use crate::backends::ftp::mock_server::{MockFtpOptions, MockFtpServer};

const REMOTE: &str = "/srv/report.pdf";

async fn server(rename_overwrites: bool) -> MockFtpServer {
    let server = MockFtpServer::start(MockFtpOptions {
        rename_overwrites,
        ..MockFtpOptions::default()
    })
    .await;
    server.put(REMOTE, b"the original", "20240101000000");
    server
}

/// The preview of `server`, checking it neither connected nor changed a file.
fn preview(server: &MockFtpServer) -> ReplacePreview {
    let (connections, paths) = (server.connections(), server.paths());
    let preview = preview_upload(&server.config());
    assert_eq!(server.connections(), connections, "the preview connected");
    assert_eq!(server.paths(), paths, "the preview changed the server");
    preview
}

#[tokio::test]
async fn a_server_not_yet_probed_is_unknown() {
    let server = server(false).await;
    assert_eq!(preview(&server), ReplacePreview::Unknown);
    assert_eq!(server.connections(), 0);
}

#[tokio::test]
async fn a_server_whose_rename_does_not_replace_writes_in_place() {
    let server = server(false).await;
    let partial = "/srv/.report.pdf.t.termihub-part";
    assert_eq!(
        plan_upload(&server.config(), REMOTE, partial).await,
        FtpUploadPlan::InPlace { existed: true }
    );
    assert_eq!(preview(&server), ReplacePreview::InPlace);
}

#[tokio::test]
async fn a_server_whose_rename_replaces_is_staged() {
    let server = server(true).await;
    let partial = "/srv/.report.pdf.t.termihub-part";
    assert_eq!(
        plan_upload(&server.config(), REMOTE, partial).await,
        FtpUploadPlan::Staged
    );
    assert_eq!(preview(&server), ReplacePreview::Staged);
}

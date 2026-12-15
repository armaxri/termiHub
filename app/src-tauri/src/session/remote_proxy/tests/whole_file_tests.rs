//! Whole-file reads and writes of agent-hosted sessions keep to the agent's
//! size contract (#7663).
//!
//! A whole-file `connection.files.read` reply must fit one desktop line and
//! a `connection.files.write` request one agent line. A file larger than
//! that moves through ranged slices when the agent offers them — so "Open
//! anyway" and an editor save of a large file still work — and otherwise
//! fails at once as too large, never sent.

use std::collections::HashMap;

use termihub_core::errors::FileErrorKind;
use termihub_core::files::MAX_RANGE_BYTES;

use super::ranged_tests::{contents, mock_agent, owned_proxy};
use super::replace_tests::{serve_replace, Files};
use super::*;

/// Larger than one whole-file reply may carry (8 MiB).
const BIG_READ: usize = 8 * 1024 * 1024 + 4321;

/// Larger than one whole-file write request may carry (under 1 MiB).
const BIG_WRITE: usize = 1024 * 1024 + 17;

async fn session(
    file_ranges: bool,
    file_replace: bool,
    files: Files,
) -> (Arc<FakeAgent>, RemoteProxy) {
    let mut mock = mock_agent(true, file_ranges);
    mock.capabilities_mut().file_replace = file_replace;
    mock.responder = Some(serve_replace(files));
    let mock = Arc::new(mock);
    let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());
    proxy
        .connect(json!({ "type": "docker", "config": {"image": "alpine"} }))
        .await
        .expect("connect should succeed");
    (mock, proxy)
}

fn sent(mock: &FakeAgent, method: &str) -> Vec<serde_json::Value> {
    mock.requests
        .lock()
        .unwrap()
        .iter()
        .filter(|(m, _)| m == method)
        .map(|(_, p)| p.clone())
        .collect()
}

/// A file larger than one whole-file reply reads through ranged slices,
/// byte-exact, and no whole-file read is sent.
#[tokio::test]
async fn a_large_read_comes_through_ranges() {
    let files: Files = Arc::new(Mutex::new(HashMap::new()));
    let remote = contents(BIG_READ);
    files
        .lock()
        .unwrap()
        .insert("/srv/big.log".to_string(), remote.clone());
    let (mock, mut proxy) = session(true, true, files).await;
    let owned = owned_proxy(&proxy);

    let read = owned.read_file("/srv/big.log").await.expect("read");
    assert!(read == remote, "byte-exact");
    assert!(sent(&mock, "connection.files.read").is_empty());
    proxy.disconnect().await.ok();
}

/// A write larger than one request line is staged through ranged slices and
/// moved over the destination, byte-exact; no slice passes the range cap and
/// no whole-file write is sent.
#[tokio::test]
async fn a_large_write_is_staged_through_ranges() {
    let files: Files = Arc::new(Mutex::new(HashMap::new()));
    files
        .lock()
        .unwrap()
        .insert("/srv/edit.txt".to_string(), b"old".to_vec());
    let (mock, mut proxy) = session(true, true, files.clone()).await;
    let owned = owned_proxy(&proxy);
    let data = contents(BIG_WRITE);

    owned
        .write_file("/srv/edit.txt", &data)
        .await
        .expect("write");

    {
        let files = files.lock().unwrap();
        assert!(files["/srv/edit.txt"] == data, "byte-exact");
        assert_eq!(files.len(), 1, "no partial left behind: {:?}", files.keys());
    }
    assert!(sent(&mock, "connection.files.write").is_empty());
    let slices = sent(&mock, "connection.files.write_range");
    assert!(!slices.is_empty());
    for slice in slices {
        assert_ne!(slice["path"], "/srv/edit.txt", "written to the partial");
        let len = slice["data"].as_str().unwrap().len();
        assert!(len <= (MAX_RANGE_BYTES as usize).div_ceil(3) * 4, "{len}");
    }
    proxy.disconnect().await.ok();
}

/// Without ranged access a write larger than one request line fails at once
/// as too large, and nothing is sent.
#[tokio::test]
async fn a_large_write_without_ranges_is_too_large() {
    let files: Files = Arc::new(Mutex::new(HashMap::new()));
    let (mock, mut proxy) = session(false, false, files).await;
    let browser = proxy.file_browser().expect("file browser");

    let err = browser
        .write_file("/srv/edit.txt", &contents(BIG_WRITE))
        .await
        .expect_err("too large");
    assert_eq!(err.kind(), FileErrorKind::TooLarge, "{err:?}");
    assert!(sent(&mock, "connection.files.write").is_empty());
    proxy.disconnect().await.ok();
}

/// A small file keeps the single whole-file request.
#[tokio::test]
async fn a_small_write_stays_one_request() {
    let files: Files = Arc::new(Mutex::new(HashMap::new()));
    let (mock, mut proxy) = session(true, true, files).await;
    let owned = owned_proxy(&proxy);
    owned.write_file("/srv/a.txt", b"hi").await.expect("write");
    assert_eq!(sent(&mock, "connection.files.write").len(), 1);
    assert!(sent(&mock, "connection.files.write_range").is_empty());
    proxy.disconnect().await.ok();
}

//! File browsing for a daemon-hosted session, end to end (#3242).
//!
//! Drives the real `daemon_loop` over a real endpoint with real `DaemonClient`
//! connects: the daemon advertises the file capability of its session's
//! `ConnectionType`, serves every file operation through that backend's own
//! browser — large reads and writes in chunks that interleave with terminal
//! output — and answers only the worker that holds the session.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use base64::Engine;

use crate::daemon::client::DaemonClient;
use crate::daemon::files_rpc::CHUNK_SIZE;
use crate::daemon::protocol::{self, MSG_ATTACH_INTENT, MSG_READY};
use crate::daemon::transport::{self, DaemonListener};
use crate::io::transport::NotificationSender;
use termihub_core::connection::{Capabilities, ConnectionType, OutputReceiver, SettingsSchema};
use termihub_core::errors::{FileError, SessionError};
use termihub_core::files::paste_guard::{ensure_paste_allowed, real_path, PathCanonicalizer};
use termihub_core::files::{FileBrowser, FileEntry, RangedFileAccess, ReplacePlan};

/// An in-memory file tree standing in for the session backend's browser (an
/// SFTP channel, a `docker exec`, an FTP control connection).
#[derive(Default)]
struct FakeFiles {
    files: StdMutex<HashMap<String, Vec<u8>>>,
    dirs: StdMutex<Vec<String>>,
    /// Whether the backend offers ranged access (#3587).
    ranges: bool,
    /// Offers ranged access up front but learns on connect that the server
    /// cannot serve slices, like FTP without `REST STREAM` (#4146).
    learns_unsupported: bool,
    /// Probes that reached the backend.
    probes: AtomicUsize,
    /// Resolves real paths on the local filesystem, like an agent-hosted
    /// local or SSH session's backend (#5333).
    resolves: bool,
    /// Moves a partial over a file in one step, like SFTP with
    /// `posix-rename@openssh.com` (#7370).
    replaces: bool,
    /// Paths a rename must not replace: a symbolic link, a file with another
    /// hard link.
    linked: StdMutex<Vec<String>>,
    /// Replace plans and replaces that reached the backend.
    replace_calls: AtomicUsize,
}

#[async_trait::async_trait]
impl PathCanonicalizer for FakeFiles {
    async fn realpath(&self, path: &str) -> Result<String, FileError> {
        termihub_core::files::paste_guard::local_realpath(path).await
    }
}

#[async_trait::async_trait]
impl RangedFileAccess for FakeFiles {
    async fn probe(&self) -> Result<(), FileError> {
        self.probes.fetch_add(1, Ordering::SeqCst);
        if self.learns_unsupported {
            Err(FileError::NotSupported)
        } else {
            Ok(())
        }
    }
    async fn read_range(&self, path: &str, offset: u64, len: u32) -> Result<Vec<u8>, FileError> {
        if self.learns_unsupported {
            return Err(FileError::NotSupported);
        }
        let files = self.files.lock().unwrap();
        let data = files
            .get(path)
            .ok_or_else(|| FileError::NotFound(path.into()))?;
        let start = (offset as usize).min(data.len());
        let end = (start + len as usize).min(data.len());
        Ok(data[start..end].to_vec())
    }
    async fn write_range(&self, path: &str, offset: u64, data: &[u8]) -> Result<(), FileError> {
        let mut files = self.files.lock().unwrap();
        let file = files.entry(path.into()).or_default();
        if offset == 0 {
            file.clear();
        } else if file.len() as u64 != offset {
            return Err(termihub_core::files::ranged::offset_mismatch(
                path,
                file.len() as u64,
                offset,
            ));
        }
        file.extend_from_slice(data);
        Ok(())
    }
    async fn shorten(&self, path: &str, len: u64) -> Result<u64, FileError> {
        let mut files = self.files.lock().unwrap();
        let file = files
            .get_mut(path)
            .ok_or_else(|| FileError::NotFound(path.into()))?;
        if len > file.len() as u64 {
            return Err(termihub_core::files::ranged::shorten_would_extend(
                path,
                file.len() as u64,
                len,
            ));
        }
        file.truncate(len as usize);
        Ok(file.len() as u64)
    }
    async fn replace_plan(&self, dest: &str, partial: &str) -> Result<ReplacePlan, FileError> {
        self.replace_calls.fetch_add(1, Ordering::SeqCst);
        if !self.replaces {
            return Err(FileError::NotSupported);
        }
        let mut files = self.files.lock().unwrap();
        let existed = files.contains_key(dest);
        if self.linked.lock().unwrap().iter().any(|p| p == dest) {
            return Ok(ReplacePlan::InPlace { existed });
        }
        // A resumed upload's partial is kept.
        files.entry(partial.into()).or_default();
        Ok(ReplacePlan::Staged)
    }
    async fn replace_file(&self, partial: &str, dest: &str) -> Result<(), FileError> {
        self.replace_calls.fetch_add(1, Ordering::SeqCst);
        if !self.replaces {
            return Err(FileError::NotSupported);
        }
        let mut files = self.files.lock().unwrap();
        let data = files
            .remove(partial)
            .ok_or_else(|| FileError::NotFound(partial.into()))?;
        files.insert(dest.into(), data);
        Ok(())
    }
}

#[async_trait::async_trait]
impl FileBrowser for FakeFiles {
    async fn list_dir(&self, path: &str) -> Result<Vec<FileEntry>, FileError> {
        if path == "/forbidden" {
            return Err(FileError::PermissionDenied("forbidden".into()));
        }
        let mut entries: Vec<FileEntry> = self
            .files
            .lock()
            .unwrap()
            .iter()
            .map(|(p, d)| FileEntry {
                name: p.rsplit('/').next().unwrap_or(p).into(),
                path: p.clone(),
                size: d.len() as u64,
                ..FileEntry::default()
            })
            .collect();
        entries.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(entries)
    }
    async fn read_file(&self, path: &str) -> Result<Vec<u8>, FileError> {
        self.files
            .lock()
            .unwrap()
            .get(path)
            .cloned()
            .ok_or_else(|| FileError::NotFound(path.into()))
    }
    async fn write_file(&self, path: &str, data: &[u8]) -> Result<(), FileError> {
        self.files
            .lock()
            .unwrap()
            .insert(path.into(), data.to_vec());
        Ok(())
    }
    async fn delete(&self, path: &str) -> Result<(), FileError> {
        self.files
            .lock()
            .unwrap()
            .remove(path)
            .map(|_| ())
            .ok_or_else(|| FileError::NotFound(path.into()))
    }
    async fn rename(&self, from: &str, to: &str) -> Result<(), FileError> {
        let mut files = self.files.lock().unwrap();
        let data = files
            .remove(from)
            .ok_or_else(|| FileError::NotFound(from.into()))?;
        files.insert(to.into(), data);
        Ok(())
    }
    async fn stat(&self, path: &str) -> Result<FileEntry, FileError> {
        let size = self
            .files
            .lock()
            .unwrap()
            .get(path)
            .map(|d| d.len() as u64)
            .ok_or_else(|| FileError::NotFound(path.into()))?;
        Ok(FileEntry {
            name: path.rsplit('/').next().unwrap_or(path).into(),
            path: path.into(),
            size,
            ..FileEntry::default()
        })
    }
    async fn mkdir(&self, path: &str) -> Result<(), FileError> {
        self.dirs.lock().unwrap().push(path.into());
        Ok(())
    }
    async fn set_permissions(&self, _path: &str, _mode: u32) -> Result<(), FileError> {
        Err(FileError::NotSupported)
    }
    async fn set_owner(
        &self,
        _path: &str,
        _uid: Option<u32>,
        _gid: Option<u32>,
    ) -> Result<(), FileError> {
        Err(FileError::NotSupported)
    }
    async fn create_symlink(&self, _target: &str, _link_path: &str) -> Result<(), FileError> {
        Err(FileError::NotSupported)
    }
    async fn copy(&self, _src: &str, _dest: &str) -> Result<(), FileError> {
        Err(FileError::NotSupported)
    }
    fn ranged(&self) -> Option<&dyn RangedFileAccess> {
        self.ranges.then_some(self as &dyn RangedFileAccess)
    }
    fn path_canonicalizer(&self) -> Option<&dyn PathCanonicalizer> {
        self.resolves.then_some(self as &dyn PathCanonicalizer)
    }
}

/// A persistent session backend (standing in for SSH / Docker) that
/// optionally has a file browser.
struct FakeConnection {
    files: Option<Arc<FakeFiles>>,
}

#[async_trait::async_trait]
impl ConnectionType for FakeConnection {
    fn type_id(&self) -> &str {
        "fake"
    }
    fn display_name(&self) -> &str {
        "Fake"
    }
    fn settings_schema(&self) -> SettingsSchema {
        SettingsSchema { groups: vec![] }
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            monitoring: false,
            file_browser: self.files.is_some(),
            graphical: false,
            resize: true,
            persistent: true,
            terminal: true,
            tunneling: false,
        }
    }
    async fn connect(&mut self, _settings: serde_json::Value) -> Result<(), SessionError> {
        Ok(())
    }
    async fn disconnect(&mut self) -> Result<(), SessionError> {
        Ok(())
    }
    fn is_connected(&self) -> bool {
        true
    }
    fn write(&self, _data: &[u8]) -> Result<(), SessionError> {
        Ok(())
    }
    fn resize(&self, _cols: u16, _rows: u16) -> Result<(), SessionError> {
        Ok(())
    }
    fn subscribe_output(&self) -> OutputReceiver {
        let (_tx, rx) = tokio::sync::mpsc::channel(1);
        rx
    }
    fn monitoring(&self) -> Option<&dyn termihub_core::monitoring::MonitoringProvider> {
        None
    }
    fn file_browser(&self) -> Option<&dyn FileBrowser> {
        self.files.as_deref().map(|f| f as &dyn FileBrowser)
    }
    fn file_browser_handle(&self) -> Option<Arc<dyn FileBrowser + Send + Sync>> {
        self.files
            .as_ref()
            .map(|f| f.clone() as Arc<dyn FileBrowser + Send + Sync>)
    }
}

fn notification_tx() -> NotificationSender {
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    tx
}

fn unique_endpoint(tag: &str) -> String {
    let id = format!(
        "itest-3242-{tag}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    transport::session_endpoint(&id)
}

/// Run a real `daemon_loop` for a session whose backend has `files`. Returns
/// the sender of the session's terminal output.
async fn spawn_daemon(
    endpoint: &str,
    files: Option<Arc<FakeFiles>>,
) -> tokio::sync::mpsc::Sender<Vec<u8>> {
    let mut listener = DaemonListener::bind(endpoint)
        .await
        .expect("bind daemon endpoint");
    let (out_tx, out_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(16);
    tokio::spawn(async move {
        let conn: Box<dyn ConnectionType> = Box::new(FakeConnection { files });
        let _ = super::super::daemon_loop(
            "files-session",
            conn,
            out_rx,
            &mut listener,
            1024 * 1024,
            None,
        )
        .await;
        listener.cleanup();
    });
    out_tx
}

async fn eventually(mut pred: impl FnMut() -> bool) -> bool {
    for _ in 0..200 {
        if pred() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    false
}

/// Deterministic, non-repeating-per-chunk test contents.
fn contents(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i % 251) as u8).collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_daemon_session_browses_through_its_own_backend() {
    let endpoint = unique_endpoint("browse");
    let files = Arc::new(FakeFiles::default());
    let _out = spawn_daemon(&endpoint, Some(files.clone())).await;

    let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker attaches");
    let browser = client
        .file_browser()
        .expect("the daemon advertises the file capability");

    browser.write_file("/srv/a.txt", b"hello").await.unwrap();
    browser.mkdir("/srv/new").await.unwrap();
    assert_eq!(*files.dirs.lock().unwrap(), vec!["/srv/new".to_string()]);
    assert_eq!(browser.stat("/srv/a.txt").await.unwrap().size, 5);
    assert_eq!(browser.read_file("/srv/a.txt").await.unwrap(), b"hello");
    browser.rename("/srv/a.txt", "/srv/b.txt").await.unwrap();
    let listed = browser.list_dir("/srv").await.unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].path, "/srv/b.txt");
    browser.delete("/srv/b.txt").await.unwrap();
    assert!(files.files.lock().unwrap().is_empty());

    // An empty file round-trips too.
    browser.write_file("/srv/empty", b"").await.unwrap();
    assert!(browser.read_file("/srv/empty").await.unwrap().is_empty());

    // Typed backend failures come back typed, not as opaque strings.
    assert!(matches!(
        browser.read_file("/missing").await,
        Err(FileError::NotFound(p)) if p == "/missing"
    ));
    assert!(matches!(
        browser.list_dir("/forbidden").await,
        Err(FileError::PermissionDenied(_))
    ));
    assert!(matches!(
        browser.set_permissions("/x", 0o644).await,
        Err(FileError::NotSupported)
    ));
}

/// A folder of 120,000 entries lists completely over the real daemon link,
/// page by page through the client's paged listing (#7736), while a
/// whole-folder listing of it is still refused as too large.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_folder_of_120k_entries_pages_across_the_daemon_link() {
    use termihub_core::errors::FileErrorKind;
    use termihub_core::files::listing::{list_page, PageRequest};

    let endpoint = unique_endpoint("paged");
    let files = Arc::new(FakeFiles::default());
    {
        let mut map = files.files.lock().unwrap();
        for i in 0..120_000 {
            map.insert(format!("/huge/f{i:06}"), Vec::new());
        }
    }
    let _out = spawn_daemon(&endpoint, Some(files.clone())).await;
    let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker attaches");
    let browser = client.file_browser().expect("file capability");
    assert!(browser.paged_listing().is_some());

    let whole = browser.list_dir("/huge").await.unwrap_err();
    assert_eq!(whole.kind(), FileErrorKind::TooLarge);

    let mut listed = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let request = PageRequest::parse(cursor.as_deref(), None).unwrap();
        let page = list_page(&*browser, "/huge", request).await.unwrap();
        termihub_core::files::check_listing(&page.entries).unwrap();
        listed.extend(page.entries.into_iter().map(|e| e.path));
        cursor = page.next_cursor;
        if cursor.is_none() {
            break;
        }
        assert!(listed.len() <= 120_000, "the cursor never ends");
    }
    let expected: Vec<String> = (0..120_000).map(|i| format!("/huge/f{i:06}")).collect();
    assert_eq!(listed, expected);
}

/// Files many chunks long cross the daemon link intact in both directions.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn large_files_cross_the_link_in_chunks() {
    let endpoint = unique_endpoint("large");
    let files = Arc::new(FakeFiles::default());
    let _out = spawn_daemon(&endpoint, Some(files.clone())).await;
    let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker attaches");
    let browser = client.file_browser().expect("file capability");

    let upload = contents(CHUNK_SIZE * 7 + 123);
    browser.write_file("/big.bin", &upload).await.unwrap();
    assert_eq!(files.files.lock().unwrap()["/big.bin"], upload);

    let download = contents(CHUNK_SIZE * 9 + 1);
    files
        .files
        .lock()
        .unwrap()
        .insert("/down.bin".into(), download.clone());
    assert_eq!(browser.read_file("/down.bin").await.unwrap(), download);
}

/// A large read does not hold the daemon link: terminal output produced while
/// the read streams still reaches the worker, and neither is corrupted.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn terminal_output_keeps_flowing_during_a_large_read() {
    let endpoint = unique_endpoint("interleave");
    let files = Arc::new(FakeFiles::default());
    let big = contents(CHUNK_SIZE * 64);
    files
        .files
        .lock()
        .unwrap()
        .insert("/huge.bin".into(), big.clone());
    let out_tx = spawn_daemon(&endpoint, Some(files)).await;

    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let client = DaemonClient::connect("s".into(), endpoint, tx)
        .await
        .expect("worker attaches");
    let browser = client.file_browser().expect("file capability");

    let read = tokio::spawn(async move { browser.read_file("/huge.bin").await });
    for i in 0..50u32 {
        out_tx
            .send(format!("line {i}\n").into_bytes())
            .await
            .expect("daemon alive");
    }
    let got = read.await.unwrap().expect("read succeeds");
    assert_eq!(got.len(), big.len());
    assert!(got == big, "read contents intact");

    let b64 = base64::engine::general_purpose::STANDARD;
    let mut output = Vec::new();
    let expected: Vec<u8> = (0..50u32)
        .flat_map(|i| format!("line {i}\n").into_bytes())
        .collect();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while output.len() < expected.len() && tokio::time::Instant::now() < deadline {
        match tokio::time::timeout(Duration::from_millis(200), rx.recv()).await {
            Ok(Some(n)) if n.method == "connection.output" => {
                output.extend(b64.decode(n.params["data"].as_str().unwrap()).unwrap());
            }
            Ok(Some(_)) => {}
            Ok(None) => break,
            Err(_) => {}
        }
    }
    assert_eq!(output, expected, "every output byte arrives, in order");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_backend_without_files_is_not_advertised() {
    let endpoint = unique_endpoint("no-files");
    let _out = spawn_daemon(&endpoint, None).await;

    let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker attaches");
    assert!(client.file_browser().is_none());
}

/// A daemon started by an older agent sends no capability frame: the current
/// worker must treat its session as unsupported rather than send it requests
/// it would silently drop.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_old_daemon_without_the_capability_frame_is_unsupported() {
    let endpoint = unique_endpoint("old-daemon");
    let mut listener = DaemonListener::bind(&endpoint).await.expect("bind");
    tokio::spawn(async move {
        let (mut reader, mut writer) = listener.accept().await.expect("accept");
        let intent = protocol::read_frame_async(&mut reader).await;
        assert!(matches!(intent, Ok(Some(f)) if f.msg_type == MSG_ATTACH_INTENT));
        protocol::write_frame_async(&mut writer, MSG_READY, &[])
            .await
            .unwrap();
        // Hold the connection open like a live pre-#3242 daemon.
        while let Ok(Some(_)) = protocol::read_frame_async(&mut reader).await {}
        listener.cleanup();
    });

    let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker attaches");
    assert!(client.file_browser().is_none());
}

/// Single-attach ownership: once another worker takes the session over, the
/// evicted worker can no longer browse it, and a browser it handed out earlier
/// fails instead of reaching the session.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_evicted_worker_loses_file_access() {
    let endpoint = unique_endpoint("evicted");
    let files = Arc::new(FakeFiles::default());
    files
        .files
        .lock()
        .unwrap()
        .insert("/secret".into(), b"s3cret".to_vec());
    let _out = spawn_daemon(&endpoint, Some(files.clone())).await;

    let client_a = DaemonClient::connect("s".into(), endpoint.clone(), notification_tx())
        .await
        .expect("worker A attaches");
    let stale = client_a.file_browser().expect("A holds the session");

    let client_b = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker B takes over");
    assert!(eventually(|| client_a.is_evicted()).await, "A is evicted");
    assert!(
        client_a.file_browser().is_none(),
        "the evicted worker has no file access"
    );
    assert!(stale.read_file("/secret").await.is_err());
    assert!(stale.write_file("/secret", b"overwrite").await.is_err());
    assert_eq!(files.files.lock().unwrap()["/secret"], b"s3cret");

    let browser = client_b.file_browser().expect("the new holder does");
    assert_eq!(browser.read_file("/secret").await.unwrap(), b"s3cret");
}

/// Ranged slices (#3587) cross the daemon link in both directions — a slice
/// larger than one data frame too — and a misplaced write comes back typed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_ranged_backend_serves_slices_through_the_daemon() {
    let endpoint = unique_endpoint("ranges");
    let files = Arc::new(FakeFiles {
        ranges: true,
        ..FakeFiles::default()
    });
    let _out = spawn_daemon(&endpoint, Some(files.clone())).await;
    let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker attaches");
    let browser = client.file_browser().expect("file capability");
    let ranged = browser
        .ranged()
        .expect("the daemon advertises ranged access");

    let first = contents(CHUNK_SIZE * 2 + 7);
    ranged.write_range("/up.bin", 0, &first).await.unwrap();
    ranged
        .write_range("/up.bin", first.len() as u64, b"tail")
        .await
        .unwrap();
    let mut expected = first.clone();
    expected.extend_from_slice(b"tail");
    assert_eq!(files.files.lock().unwrap()["/up.bin"], expected);

    assert!(matches!(
        ranged.write_range("/up.bin", 3, b"X").await,
        Err(FileError::OperationFailed(m)) if m.contains("expected 3")
    ));

    let slice = ranged
        .read_range("/up.bin", 5, (CHUNK_SIZE * 2) as u32)
        .await
        .unwrap();
    assert_eq!(slice, expected[5..5 + CHUNK_SIZE * 2]);
    let tail = ranged
        .read_range("/up.bin", expected.len() as u64 - 2, 64)
        .await
        .unwrap();
    assert_eq!(tail, b"il");
    assert!(matches!(
        ranged.read_range("/missing", 0, 4).await,
        Err(FileError::NotFound(_))
    ));
}

/// The zero-length probe is forwarded to the daemon's live browser (#4146):
/// a backend that offered slices up front but learns on connect that it
/// cannot serve them (FTP without `REST STREAM`) refuses the probe as
/// not-supported — so the desktop falls back to whole-file transfers — while
/// a supporting backend confirms it. Neither moves any file data.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_ranged_probe_reaches_the_daemons_live_browser() {
    for (learns_unsupported, label) in [(true, "probe-no"), (false, "probe-ok")] {
        let endpoint = unique_endpoint(label);
        let files = Arc::new(FakeFiles {
            ranges: true,
            learns_unsupported,
            ..FakeFiles::default()
        });
        let _out = spawn_daemon(&endpoint, Some(files.clone())).await;
        let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
            .await
            .expect("worker attaches");
        let browser = client.file_browser().expect("file capability");
        let ranged = browser
            .ranged()
            .expect("advertised for the whole session at start");

        let probed = ranged.probe().await;
        if learns_unsupported {
            assert!(
                matches!(probed, Err(FileError::NotSupported)),
                "the live browser's refusal comes back typed: {probed:?}"
            );
        } else {
            probed.expect("a supporting backend confirms the probe");
        }
        assert_eq!(files.probes.load(Ordering::SeqCst), 1, "forwarded once");
        assert!(files.files.lock().unwrap().is_empty(), "no file data moved");
    }
}

/// A backend whose browser has no ranged access is not advertised as having
/// it, so the worker never asks.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_backend_without_ranges_is_not_advertised() {
    let endpoint = unique_endpoint("no-ranges");
    let _out = spawn_daemon(&endpoint, Some(Arc::new(FakeFiles::default()))).await;
    let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker attaches");
    let browser = client.file_browser().expect("file capability");
    assert!(browser.ranged().is_none());
}

/// A daemon from before #3587 advertises files but not ranges: its browser
/// offers no ranged access, so no request it would drop is ever sent.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pre_ranges_daemon_offers_files_without_ranges() {
    let endpoint = unique_endpoint("pre-ranges");
    let mut listener = DaemonListener::bind(&endpoint).await.expect("bind");
    tokio::spawn(async move {
        let (mut reader, mut writer) = listener.accept().await.expect("accept");
        let intent = protocol::read_frame_async(&mut reader).await;
        assert!(matches!(intent, Ok(Some(f)) if f.msg_type == MSG_ATTACH_INTENT));
        protocol::write_frame_async(
            &mut writer,
            protocol::MSG_CAPABILITIES,
            &[protocol::CAP_FILES],
        )
        .await
        .unwrap();
        protocol::write_frame_async(&mut writer, MSG_READY, &[])
            .await
            .unwrap();
        while let Ok(Some(_)) = protocol::read_frame_async(&mut reader).await {}
        listener.cleanup();
    });

    let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker attaches");
    let browser = client.file_browser().expect("files advertised");
    assert!(browser.ranged().is_none());
}

/// A symlinked folder on the session backend's host (#5333): `<root>/link`
/// points at `<root>/data`, which holds `f`.
#[cfg(unix)]
fn linked_tree() -> (tempfile::TempDir, String) {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = std::fs::canonicalize(dir.path())
        .expect("canonical tempdir")
        .to_string_lossy()
        .into_owned();
    std::fs::create_dir_all(format!("{root}/data/sub")).expect("mkdir");
    std::fs::write(format!("{root}/data/f"), b"payload").expect("write");
    std::os::unix::fs::symlink(format!("{root}/data"), format!("{root}/link")).expect("link");
    (dir, root)
}

/// The worker resolves real paths through the session daemon's backend
/// (#5333), so the same-session paste guard sees through a symlink alias on
/// the session's host and refuses before anything is written.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_daemon_session_resolves_real_paths_through_its_backend() {
    let (_dir, root) = linked_tree();
    let endpoint = unique_endpoint("realpath");
    let files = Arc::new(FakeFiles {
        resolves: true,
        ..FakeFiles::default()
    });
    let _out = spawn_daemon(&endpoint, Some(files.clone())).await;
    let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker attaches");
    let browser = client.file_browser().expect("file capability");
    assert!(browser.path_canonicalizer().is_some(), "advertised");

    let src = format!("{root}/data/f");
    let alias = format!("{root}/link/f");
    assert_eq!(real_path(browser.as_ref(), &alias).await.unwrap(), src);
    assert_eq!(
        real_path(browser.as_ref(), &format!("{root}/link/new"))
            .await
            .unwrap(),
        format!("{root}/data/new"),
        "a missing final name resolves through its parent"
    );

    let err = ensure_paste_allowed(browser.as_ref(), &src, &alias, false)
        .await
        .expect_err("the alias is the source");
    assert_eq!(
        err.to_string(),
        format!(
            "Operation failed: copy {src} to {alias} refused: \
             source and destination are the same file"
        )
    );
    let folder = format!("{root}/data");
    let into = format!("{root}/link/sub/copy");
    let err = ensure_paste_allowed(browser.as_ref(), &folder, &into, true)
        .await
        .expect_err("inside the source");
    assert!(
        err.to_string()
            .ends_with("the destination is inside the source folder"),
        "{err}"
    );
    assert_eq!(std::fs::read(&src).unwrap(), b"payload");
    assert!(!std::path::Path::new(&into).exists(), "nothing was created");
    assert!(
        files.files.lock().unwrap().is_empty(),
        "nothing was written"
    );
}

/// A backend without a resolver answers `NotSupported` through the daemon,
/// so the desktop falls back to its lexical check.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_daemon_backend_without_a_resolver_is_not_supported() {
    let endpoint = unique_endpoint("realpath-none");
    let _out = spawn_daemon(&endpoint, Some(Arc::new(FakeFiles::default()))).await;
    let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker attaches");
    let browser = client.file_browser().expect("file capability");
    assert!(matches!(
        real_path(browser.as_ref(), "/srv/x").await,
        Err(FileError::NotSupported)
    ));
}

/// A daemon from before #5333 (it survives agent upgrades) advertises files
/// but not real paths: no request it would drop is sent, and the paste guard
/// keeps its lexical check.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pre_realpath_daemon_keeps_the_lexical_check() {
    let endpoint = unique_endpoint("pre-realpath");
    let mut listener = DaemonListener::bind(&endpoint).await.expect("bind");
    let requests = Arc::new(AtomicUsize::new(0));
    let seen = requests.clone();
    tokio::spawn(async move {
        let (mut reader, mut writer) = listener.accept().await.expect("accept");
        let intent = protocol::read_frame_async(&mut reader).await;
        assert!(matches!(intent, Ok(Some(f)) if f.msg_type == MSG_ATTACH_INTENT));
        protocol::write_frame_async(
            &mut writer,
            protocol::MSG_CAPABILITIES,
            &[protocol::CAP_FILES | protocol::CAP_FILE_RANGES],
        )
        .await
        .unwrap();
        protocol::write_frame_async(&mut writer, MSG_READY, &[])
            .await
            .unwrap();
        while let Ok(Some(frame)) = protocol::read_frame_async(&mut reader).await {
            if frame.msg_type == protocol::MSG_FILE_REQUEST {
                seen.fetch_add(1, Ordering::SeqCst);
            }
        }
        listener.cleanup();
    });

    let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker attaches");
    let browser = client.file_browser().expect("files advertised");
    assert!(browser.path_canonicalizer().is_none());
    let resolved = tokio::time::timeout(
        Duration::from_secs(5),
        real_path(browser.as_ref(), "/srv/x"),
    )
    .await
    .expect("answered at once, without a request");
    assert!(matches!(resolved, Err(FileError::NotSupported)));
    let guard = tokio::time::timeout(
        Duration::from_secs(5),
        ensure_paste_allowed(browser.as_ref(), "/srv/d", "/srv/x/../d/copy", true),
    )
    .await
    .expect("answered at once");
    assert!(guard.is_err(), "a respelled path is still refused");
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(requests.load(Ordering::SeqCst), 0, "nothing was sent");
}

/// The worker shortens files through the session daemon's backend (#5736):
/// the size afterwards comes back, a length past the end is refused with the
/// backend's own message, and a missing file stays `NotFound`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_daemon_session_shortens_files_through_its_backend() {
    let endpoint = unique_endpoint("truncate");
    let files = Arc::new(FakeFiles {
        ranges: true,
        ..FakeFiles::default()
    });
    files
        .files
        .lock()
        .unwrap()
        .insert("/up.bin".into(), b"checkpoint+junk".to_vec());
    let _out = spawn_daemon(&endpoint, Some(files.clone())).await;
    let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker attaches");
    let browser = client.file_browser().expect("file capability");
    let ranged = browser.ranged().expect("ranges advertised");

    assert_eq!(ranged.shorten("/up.bin", 10).await.unwrap(), 10);
    assert_eq!(files.files.lock().unwrap()["/up.bin"], b"checkpoint");
    let err = ranged.shorten("/up.bin", 11).await.unwrap_err();
    assert!(err.to_string().contains("refusing to extend"), "{err}");
    assert_eq!(files.files.lock().unwrap()["/up.bin"], b"checkpoint");
    assert!(matches!(
        ranged.shorten("/gone", 0).await,
        Err(FileError::NotFound(_))
    ));
}

/// A daemon from before #5736 (it survives agent upgrades) sends a one-byte
/// capabilities frame: the worker reads "no truncate" and answers
/// `NotSupported` at once, without a request the daemon would drop.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pre_truncate_daemon_is_never_asked_to_shorten() {
    let endpoint = unique_endpoint("pre-truncate");
    let mut listener = DaemonListener::bind(&endpoint).await.expect("bind");
    let requests = Arc::new(AtomicUsize::new(0));
    let seen = requests.clone();
    tokio::spawn(async move {
        let (mut reader, mut writer) = listener.accept().await.expect("accept");
        let intent = protocol::read_frame_async(&mut reader).await;
        assert!(matches!(intent, Ok(Some(f)) if f.msg_type == MSG_ATTACH_INTENT));
        protocol::write_frame_async(
            &mut writer,
            protocol::MSG_CAPABILITIES,
            &[protocol::CAP_FILES | protocol::CAP_FILE_RANGES | protocol::CAP_FILE_REALPATH],
        )
        .await
        .unwrap();
        protocol::write_frame_async(&mut writer, MSG_READY, &[])
            .await
            .unwrap();
        while let Ok(Some(frame)) = protocol::read_frame_async(&mut reader).await {
            if frame.msg_type == protocol::MSG_FILE_REQUEST {
                seen.fetch_add(1, Ordering::SeqCst);
            }
        }
        listener.cleanup();
    });

    let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker attaches");
    let browser = client.file_browser().expect("files advertised");
    let ranged = browser.ranged().expect("ranges advertised");
    let shortened = tokio::time::timeout(Duration::from_secs(5), ranged.shorten("/up.bin", 0))
        .await
        .expect("answered at once, without a request");
    assert!(matches!(shortened, Err(FileError::NotSupported)));
    assert_eq!(requests.load(Ordering::SeqCst), 0, "nothing was sent");
}

/// An upload into a daemon-hosted session is staged through the session's
/// own backend (#7370): the plan creates the partial, the chunks land in it
/// while the destination keeps every byte, and the replace moves it over the
/// destination in one step. A destination a rename must not replace is
/// planned in place.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_daemon_session_stages_an_upload_through_its_backend() {
    let endpoint = unique_endpoint("replace");
    let files = Arc::new(FakeFiles {
        ranges: true,
        replaces: true,
        ..FakeFiles::default()
    });
    files
        .files
        .lock()
        .unwrap()
        .insert("/srv/a.txt".into(), b"the original".to_vec());
    files.linked.lock().unwrap().push("/srv/link.txt".into());
    let _out = spawn_daemon(&endpoint, Some(files.clone())).await;
    let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker attaches");
    let browser = client.file_browser().expect("file capability");
    let ranged = browser.ranged().expect("ranges advertised");
    let partial = "/srv/.a.txt.t1.termihub-part";

    assert_eq!(
        ranged.replace_plan("/srv/a.txt", partial).await.unwrap(),
        ReplacePlan::Staged
    );
    assert!(
        files.files.lock().unwrap().contains_key(partial),
        "the plan created the partial"
    );
    ranged.write_range(partial, 0, b"the new ").await.unwrap();
    ranged.write_range(partial, 8, b"content").await.unwrap();
    assert_eq!(
        files.files.lock().unwrap()["/srv/a.txt"],
        b"the original",
        "untouched until the replace"
    );

    ranged.replace_file(partial, "/srv/a.txt").await.unwrap();
    {
        let stored = files.files.lock().unwrap();
        assert_eq!(stored["/srv/a.txt"], b"the new content");
        assert!(!stored.contains_key(partial), "the partial moved");
    }

    // What a rename must not replace is written in place; nothing is created.
    assert_eq!(
        ranged
            .replace_plan("/srv/link.txt", "/srv/.link.txt.t2.termihub-part")
            .await
            .unwrap(),
        ReplacePlan::InPlace { existed: false }
    );
    assert!(!files
        .files
        .lock()
        .unwrap()
        .contains_key("/srv/.link.txt.t2.termihub-part"));
    // A failed replace keeps its typed error across the socket.
    assert!(matches!(
        ranged
            .replace_file("/srv/.gone.termihub-part", "/srv/a.txt")
            .await,
        Err(FileError::NotFound(_))
    ));
    assert_eq!(
        files.files.lock().unwrap()["/srv/a.txt"],
        b"the new content"
    );
}

/// A backend that cannot rename over a file (FTP, Docker, WSL) answers
/// `NotSupported` through the daemon, so the upload writes in place.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_daemon_backend_that_cannot_replace_is_not_supported() {
    let endpoint = unique_endpoint("no-replace");
    let files = Arc::new(FakeFiles {
        ranges: true,
        ..FakeFiles::default()
    });
    let _out = spawn_daemon(&endpoint, Some(files.clone())).await;
    let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker attaches");
    let browser = client.file_browser().expect("file capability");
    let ranged = browser.ranged().expect("ranges advertised");

    assert!(matches!(
        ranged.replace_plan("/a", "/.a.t.termihub-part").await,
        Err(FileError::NotSupported)
    ));
    assert!(matches!(
        ranged.replace_file("/.a.t.termihub-part", "/a").await,
        Err(FileError::NotSupported)
    ));
    assert_eq!(
        files.replace_calls.load(Ordering::SeqCst),
        2,
        "the backend itself answered"
    );
    assert!(
        files.files.lock().unwrap().is_empty(),
        "nothing was created"
    );
}

/// A daemon from before #7370 (it survives agent upgrades) advertises
/// truncate but not the replacing rename: the worker answers `NotSupported`
/// at once, without a request the daemon would drop, and the upload writes
/// in place as it did before.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pre_replace_daemon_is_never_asked_to_replace() {
    let endpoint = unique_endpoint("pre-replace");
    let mut listener = DaemonListener::bind(&endpoint).await.expect("bind");
    let requests = Arc::new(AtomicUsize::new(0));
    let seen = requests.clone();
    tokio::spawn(async move {
        let (mut reader, mut writer) = listener.accept().await.expect("accept");
        let intent = protocol::read_frame_async(&mut reader).await;
        assert!(matches!(intent, Ok(Some(f)) if f.msg_type == MSG_ATTACH_INTENT));
        protocol::write_frame_async(
            &mut writer,
            protocol::MSG_CAPABILITIES,
            &[
                protocol::CAP_FILES | protocol::CAP_FILE_RANGES | protocol::CAP_FILE_REALPATH,
                protocol::CAP2_FILE_TRUNCATE,
            ],
        )
        .await
        .unwrap();
        protocol::write_frame_async(&mut writer, MSG_READY, &[])
            .await
            .unwrap();
        while let Ok(Some(frame)) = protocol::read_frame_async(&mut reader).await {
            if frame.msg_type == protocol::MSG_FILE_REQUEST {
                seen.fetch_add(1, Ordering::SeqCst);
            }
        }
        listener.cleanup();
    });

    let client = DaemonClient::connect("s".into(), endpoint, notification_tx())
        .await
        .expect("worker attaches");
    let browser = client.file_browser().expect("files advertised");
    let ranged = browser.ranged().expect("ranges advertised");
    let planned = tokio::time::timeout(
        Duration::from_secs(5),
        ranged.replace_plan("/a", "/.a.t.termihub-part"),
    )
    .await
    .expect("answered at once, without a request");
    assert!(matches!(planned, Err(FileError::NotSupported)));
    let replaced = tokio::time::timeout(
        Duration::from_secs(5),
        ranged.replace_file("/.a.t.termihub-part", "/a"),
    )
    .await
    .expect("answered at once, without a request");
    assert!(matches!(replaced, Err(FileError::NotSupported)));
    assert_eq!(requests.load(Ordering::SeqCst), 0, "nothing was sent");
}

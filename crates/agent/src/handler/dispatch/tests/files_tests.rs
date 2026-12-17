//! `connection.files.*` for agent-hosted sessions (#3242): SSH, Docker, FTP
//! and WSL sessions browse through their own backend's file browser, a session
//! this client does not hold is refused, and every failure keeps its JSON-RPC
//! code.

use super::*;
use std::collections::HashMap;
use std::sync::Mutex as StdMutex;

use base64::Engine;
use termihub_core::errors::FileError;
use termihub_core::files::{FileBrowser, FileEntry, RangedFileAccess, MAX_RANGE_BYTES};
use termihub_core::protocol::methods::FilesReadRangeResult;

use crate::session::manager::SessionProcessError;

/// An in-memory file tree standing in for a session backend's own browser
/// (SFTP, `docker exec`, the FTP control connection, the WSL share).
struct FakeBrowser {
    host: String,
    files: StdMutex<HashMap<String, Vec<u8>>>,
    /// Whether it offers ranged access (#3587).
    ranges: bool,
    /// Every ranged read and write reaching the backend, as `(op, offset)`;
    /// a probe is recorded as `("probe", 0)`.
    range_calls: StdMutex<Vec<(&'static str, u64)>>,
    /// Offers ranged access up front but learns on connect that it cannot
    /// serve slices, like FTP without `REST STREAM` (#4146).
    learns_unsupported: bool,
}

impl FakeBrowser {
    fn new(host: &str) -> Arc<Self> {
        Arc::new(Self::with_ranges(host, true))
    }

    fn without_ranges(host: &str) -> Arc<Self> {
        Arc::new(Self::with_ranges(host, false))
    }

    fn with_ranges(host: &str, ranges: bool) -> Self {
        Self {
            host: host.to_string(),
            files: StdMutex::new(HashMap::new()),
            ranges,
            range_calls: StdMutex::new(Vec::new()),
            learns_unsupported: false,
        }
    }

    fn learning_unsupported(host: &str) -> Arc<Self> {
        Arc::new(Self {
            learns_unsupported: true,
            ..Self::with_ranges(host, true)
        })
    }

    fn entry(&self, path: &str, size: u64) -> FileEntry {
        FileEntry {
            name: path.rsplit('/').next().unwrap_or(path).to_string(),
            path: path.to_string(),
            size,
            ..FileEntry::default()
        }
    }
}

#[async_trait::async_trait]
impl FileBrowser for FakeBrowser {
    async fn list_dir(&self, path: &str) -> Result<Vec<FileEntry>, FileError> {
        let mut entries = vec![self.entry(&format!("{path}/{}-only", self.host), 0)];
        for (p, data) in self.files.lock().unwrap().iter() {
            entries.push(self.entry(p, data.len() as u64));
        }
        Ok(entries)
    }
    async fn read_file(&self, path: &str) -> Result<Vec<u8>, FileError> {
        self.files
            .lock()
            .unwrap()
            .get(path)
            .cloned()
            .ok_or_else(|| FileError::NotFound(path.to_string()))
    }
    async fn write_file(&self, path: &str, data: &[u8]) -> Result<(), FileError> {
        self.files
            .lock()
            .unwrap()
            .insert(path.to_string(), data.to_vec());
        Ok(())
    }
    async fn delete(&self, path: &str) -> Result<(), FileError> {
        self.files
            .lock()
            .unwrap()
            .remove(path)
            .map(|_| ())
            .ok_or_else(|| FileError::NotFound(path.to_string()))
    }
    async fn rename(&self, from: &str, to: &str) -> Result<(), FileError> {
        let mut files = self.files.lock().unwrap();
        let data = files
            .remove(from)
            .ok_or_else(|| FileError::NotFound(from.to_string()))?;
        files.insert(to.to_string(), data);
        Ok(())
    }
    async fn stat(&self, path: &str) -> Result<FileEntry, FileError> {
        let size = self
            .files
            .lock()
            .unwrap()
            .get(path)
            .map(|d| d.len() as u64)
            .ok_or_else(|| FileError::NotFound(path.to_string()))?;
        Ok(self.entry(path, size))
    }
    async fn mkdir(&self, path: &str) -> Result<(), FileError> {
        self.files
            .lock()
            .unwrap()
            .insert(format!("{path}/"), Vec::new());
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
}

#[async_trait::async_trait]
impl RangedFileAccess for FakeBrowser {
    async fn probe(&self) -> Result<(), FileError> {
        self.range_calls.lock().unwrap().push(("probe", 0));
        if self.learns_unsupported {
            Err(FileError::NotSupported)
        } else {
            Ok(())
        }
    }
    async fn read_range(&self, path: &str, offset: u64, len: u32) -> Result<Vec<u8>, FileError> {
        self.range_calls.lock().unwrap().push(("read", offset));
        let files = self.files.lock().unwrap();
        let data = files
            .get(path)
            .ok_or_else(|| FileError::NotFound(path.to_string()))?;
        let start = (offset as usize).min(data.len());
        let end = (start + len as usize).min(data.len());
        Ok(data[start..end].to_vec())
    }
    async fn write_range(&self, path: &str, offset: u64, data: &[u8]) -> Result<(), FileError> {
        self.range_calls.lock().unwrap().push(("write", offset));
        let mut files = self.files.lock().unwrap();
        let file = files.entry(path.to_string()).or_default();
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
}

type Resolution = Result<Arc<dyn FileBrowser + Send + Sync>, SessionProcessError>;

/// Session manager double whose file browser resolution is scripted per session.
struct FilesSessionManager {
    registry: termihub_core::connection::ConnectionTypeRegistry,
    resolutions: StdMutex<HashMap<String, Resolution>>,
}

impl FilesSessionManager {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            registry: crate::registry::build_registry(),
            resolutions: StdMutex::new(HashMap::new()),
        })
    }

    fn script(&self, session_id: &str, resolution: Resolution) {
        self.resolutions
            .lock()
            .unwrap()
            .insert(session_id.to_string(), resolution);
    }
}

#[async_trait::async_trait]
impl SessionManagerApi for FilesSessionManager {
    fn registry(&self) -> &termihub_core::connection::ConnectionTypeRegistry {
        &self.registry
    }
    async fn create(
        &self,
        _type_id: &str,
        _title: String,
        _settings: Value,
        _definition_id: Option<String>,
    ) -> Result<crate::session::types::SessionSnapshot, SessionCreateError> {
        Err(SessionCreateError::InvalidConfig("unused".into()))
    }
    async fn list(&self) -> Vec<crate::session::types::SessionSnapshot> {
        Vec::new()
    }
    async fn get_session_type_id(&self, _session_id: &str) -> Option<String> {
        None
    }
    async fn session_process_manager(
        &self,
        _session_id: &str,
    ) -> Result<Arc<dyn termihub_core::monitoring::ProcessManager + Send + Sync>, SessionProcessError>
    {
        Err(SessionProcessError::Unknown)
    }
    async fn session_file_browser(&self, session_id: &str) -> Resolution {
        self.resolutions
            .lock()
            .unwrap()
            .get(session_id)
            .cloned()
            .unwrap_or(Err(SessionProcessError::Unknown))
    }
    async fn close(&self, _session_id: &str) -> bool {
        false
    }
    async fn active_count(&self) -> u32 {
        0
    }
    async fn request_deferred_update(
        &self,
        _binary_path: Option<String>,
        _version: Option<String>,
        _expected_sha256: Option<String>,
        _signature: Option<String>,
        _pinned_version: Option<String>,
    ) -> Result<DeferredUpdateOutcome, DeferredUpdateError> {
        Ok(DeferredUpdateOutcome::Applying)
    }
    async fn attach(&self, _session_id: &str) -> Result<(), String> {
        Ok(())
    }
    async fn detach(&self, _session_id: &str) -> Result<(), String> {
        Ok(())
    }
    async fn write_input(&self, _session_id: &str, _data: &[u8]) -> Result<(), String> {
        Ok(())
    }
    async fn resize(&self, _session_id: &str, _cols: u16, _rows: u16) -> Result<(), String> {
        Ok(())
    }
    async fn get_buffer(
        &self,
        _session_id: &str,
    ) -> Result<crate::daemon::client::SessionBuffer, String> {
        Ok(Default::default())
    }
    async fn set_persistent_buffer_size_bytes(&self, _bytes: usize) {}
    async fn agent_forward_write(&self, _stream_id: &str, _data: Vec<u8>) {}
    async fn agent_forward_close(&self, _stream_id: &str) {}
    async fn agent_forward_connect(
        &self,
        _stream_id: &str,
        _host: &str,
        _port: u16,
    ) -> Result<(), String> {
        Ok(())
    }
}

async fn handler_with(sessions: Arc<FilesSessionManager>) -> AgentHandler {
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    let tmp = std::env::temp_dir().join(format!("termihub-files-{}.json", uuid::Uuid::new_v4()));
    let conn_store = Arc::new(ConnectionStore::new_temp(tmp));
    let monitoring = Arc::new(crate::monitoring::MonitoringManager::new(
        tx,
        conn_store.clone(),
    ));
    let handler = AgentHandler::new(
        sessions as Arc<dyn SessionManagerApi>,
        conn_store as Arc<dyn ConnectionStoreApi>,
        monitoring as Arc<dyn MonitoringManagerApi>,
    )
    .unwrap();
    init_handler(&handler).await;
    handler
}

fn b64(data: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(data)
}

#[tokio::test]
async fn initialize_advertises_session_files() {
    let handler = make_handler();
    let r = dispatch(&handler, "initialize", init_params(), 1).await;
    assert_eq!(r["result"]["capabilities"]["sessionFiles"], true, "{r}");
}

/// Each agent-hosted session type lists through its own backend — the
/// browser shows that session's files, never the agent host's.
#[tokio::test]
async fn ssh_docker_ftp_and_wsl_sessions_list_their_own_files() {
    let sessions = FilesSessionManager::new();
    for host in ["ssh", "docker", "ftp", "wsl"] {
        sessions.script(&format!("{host}-session"), Ok(FakeBrowser::new(host)));
    }
    let handler = handler_with(sessions).await;

    for host in ["ssh", "docker", "ftp", "wsl"] {
        let r = dispatch(
            &handler,
            pm::CONNECTION_FILES_LIST,
            json!({"connection_id": format!("{host}-session"), "path": "/srv"}),
            2,
        )
        .await;
        let listed: FilesListResult =
            serde_json::from_value(r["result"].clone()).unwrap_or_else(|e| panic!("{e}: {r}"));
        assert_eq!(listed.entries[0].path, format!("/srv/{host}-only"));
    }
}

/// Write, stat, read, rename, mkdir and delete all reach the session's own
/// backend, and never another session's.
#[tokio::test]
async fn file_operations_reach_the_sessions_backend() {
    let sessions = FilesSessionManager::new();
    let docker = FakeBrowser::new("docker");
    let ssh = FakeBrowser::new("ssh");
    sessions.script("docker-session", Ok(docker.clone()));
    sessions.script("ssh-session", Ok(ssh.clone()));
    let handler = handler_with(sessions).await;
    let id = "docker-session";

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_WRITE,
        json!({"connection_id": id, "path": "/app/a.txt", "data": b64(b"container data")}),
        2,
    )
    .await;
    assert!(r.get("error").is_none(), "{r}");

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_STAT,
        json!({"connection_id": id, "path": "/app/a.txt"}),
        3,
    )
    .await;
    assert_eq!(r["result"]["size"], 14, "{r}");

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_READ,
        json!({"connection_id": id, "path": "/app/a.txt"}),
        4,
    )
    .await;
    let read: FilesReadResult = serde_json::from_value(r["result"].clone()).unwrap();
    assert_eq!(read.data, b64(b"container data"));

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_RENAME,
        json!({"connection_id": id, "old_path": "/app/a.txt", "new_path": "/app/b.txt"}),
        5,
    )
    .await;
    assert!(r.get("error").is_none(), "{r}");

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_MKDIR,
        json!({"connection_id": id, "path": "/app/dir"}),
        6,
    )
    .await;
    assert!(r.get("error").is_none(), "{r}");

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_DELETE,
        json!({"connectionId": id, "path": "/app/b.txt", "isDirectory": false}),
        7,
    )
    .await;
    assert!(r.get("error").is_none(), "{r}");

    let files = docker.files.lock().unwrap();
    assert!(files.contains_key("/app/dir/"));
    assert!(!files.contains_key("/app/b.txt"));
    assert!(
        ssh.files.lock().unwrap().is_empty(),
        "an operation never leaks into another session"
    );
}

/// A backend failure keeps its code: a missing file is `FILE_NOT_FOUND`, an
/// operation the backend cannot do is `FILE_BROWSING_NOT_SUPPORTED`.
#[tokio::test]
async fn backend_failures_keep_their_codes() {
    let sessions = FilesSessionManager::new();
    sessions.script("ftp-session", Ok(FakeBrowser::new("ftp")));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_READ,
        json!({"connection_id": "ftp-session", "path": "/missing"}),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::FILE_NOT_FOUND, "{r}");

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_SET_PERMISSIONS,
        json!({"connection_id": "ftp-session", "path": "/x", "mode": 420}),
        3,
    )
    .await;
    assert_eq!(
        r["error"]["code"],
        errors::FILE_BROWSING_NOT_SUPPORTED,
        "{r}"
    );
}

/// Ownership: a session this client does not hold (another desktop's, or one
/// it detached from) is refused for reads and writes alike, and nothing is
/// written.
#[tokio::test]
async fn a_session_held_by_another_client_is_refused() {
    let sessions = FilesSessionManager::new();
    sessions.script("theirs", Err(SessionProcessError::HeldElsewhere));
    let handler = handler_with(sessions).await;

    for (method, params) in [
        (
            pm::CONNECTION_FILES_LIST,
            json!({"connection_id": "theirs", "path": "/"}),
        ),
        (
            pm::CONNECTION_FILES_READ,
            json!({"connection_id": "theirs", "path": "/etc/passwd"}),
        ),
        (
            pm::CONNECTION_FILES_WRITE,
            json!({"connection_id": "theirs", "path": "/x", "data": b64(b"x")}),
        ),
    ] {
        let r = dispatch(&handler, method, params, 2).await;
        assert_eq!(
            r["error"]["code"],
            errors::SESSION_HELD_BY_OTHER,
            "{method}: {r}"
        );
    }
}

#[tokio::test]
async fn an_exited_session_is_not_running() {
    let sessions = FilesSessionManager::new();
    sessions.script("gone", Err(SessionProcessError::Exited));
    let handler = handler_with(sessions).await;
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_LIST,
        json!({"connection_id": "gone", "path": "/"}),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::SESSION_NOT_RUNNING, "{r}");
}

/// A backend without a file browser — or a session daemon started by an older
/// agent — is not supported, with the reason in the message.
#[tokio::test]
async fn a_backend_without_files_is_not_supported() {
    let sessions = FilesSessionManager::new();
    sessions.script(
        "old-daemon",
        Err(SessionProcessError::Unsupported(
            "started by an older agent — reopen it".into(),
        )),
    );
    let handler = handler_with(sessions).await;
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_LIST,
        json!({"connection_id": "old-daemon", "path": "/"}),
        2,
    )
    .await;
    assert_eq!(
        r["error"]["code"],
        errors::FILE_BROWSING_NOT_SUPPORTED,
        "{r}"
    );
    assert!(
        r["error"]["message"]
            .as_str()
            .unwrap()
            .contains("reopen it"),
        "{r}"
    );
}

/// An id that is neither a session of this client nor a saved connection is
/// not found — it never falls back to the agent host's filesystem.
#[tokio::test]
async fn an_unknown_id_is_not_found() {
    let handler = handler_with(FilesSessionManager::new()).await;
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_LIST,
        json!({"connection_id": "someone-elses-session", "path": "/"}),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::CONNECTION_NOT_FOUND, "{r}");
}

// ── connection.files.read_range / write_range (#3587) ──────────────

#[tokio::test]
async fn initialize_advertises_file_ranges() {
    let handler = make_handler();
    let r = dispatch(&handler, "initialize", init_params(), 1).await;
    assert_eq!(r["result"]["capabilities"]["fileRanges"], true, "{r}");
}

/// Slices are written at the current size and read back at an offset, with
/// `eof` set on a short read, all through the session's own backend.
#[tokio::test]
async fn ranged_slices_reach_the_sessions_backend() {
    let sessions = FilesSessionManager::new();
    let docker = FakeBrowser::new("docker");
    let ssh = FakeBrowser::new("ssh");
    sessions.script("docker-session", Ok(docker.clone()));
    sessions.script("ssh-session", Ok(ssh.clone()));
    let handler = handler_with(sessions).await;
    let id = "docker-session";

    for (offset, data) in [(0, &b"hello "[..]), (6, &b"world"[..])] {
        let r = dispatch(
            &handler,
            pm::CONNECTION_FILES_WRITE_RANGE,
            json!({"connection_id": id, "path": "/app/f", "offset": offset, "data": b64(data)}),
            2,
        )
        .await;
        assert!(r.get("error").is_none(), "{r}");
    }
    assert_eq!(docker.files.lock().unwrap()["/app/f"], b"hello world");

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_READ_RANGE,
        json!({"connection_id": id, "path": "/app/f", "offset": 6, "length": 3}),
        3,
    )
    .await;
    let read: FilesReadRangeResult = serde_json::from_value(r["result"].clone()).unwrap();
    assert_eq!((read.data, read.eof), (b64(b"wor"), false));

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_READ_RANGE,
        json!({"connection_id": id, "path": "/app/f", "offset": 9, "length": 8}),
        4,
    )
    .await;
    let read: FilesReadRangeResult = serde_json::from_value(r["result"].clone()).unwrap();
    assert_eq!((read.data, read.eof), (b64(b"ld"), true));
    assert!(
        ssh.files.lock().unwrap().is_empty(),
        "no cross-session leak"
    );
}

/// A write that would not land at the end of the file is refused by the
/// backend and nothing changes.
#[tokio::test]
async fn a_misplaced_ranged_write_is_refused() {
    let sessions = FilesSessionManager::new();
    let ssh = FakeBrowser::new("ssh");
    ssh.files
        .lock()
        .unwrap()
        .insert("/f".into(), b"abcdef".to_vec());
    sessions.script("ssh-session", Ok(ssh.clone()));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_WRITE_RANGE,
        json!({"connection_id": "ssh-session", "path": "/f", "offset": 2, "data": b64(b"X")}),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::FILE_OPERATION_FAILED, "{r}");
    assert_eq!(ssh.files.lock().unwrap()["/f"], b"abcdef");
}

/// A zero-length read is the capability probe: it succeeds on a ranged
/// backend without reading anything (the path need not even exist).
#[tokio::test]
async fn a_zero_length_read_probes_without_io() {
    let sessions = FilesSessionManager::new();
    let wsl = FakeBrowser::new("wsl");
    sessions.script("wsl-session", Ok(wsl.clone()));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_READ_RANGE,
        json!({"connection_id": "wsl-session", "path": "", "offset": 0, "length": 0}),
        2,
    )
    .await;
    assert_eq!(r["result"]["data"], "", "{r}");
    assert_eq!(
        *wsl.range_calls.lock().unwrap(),
        [("probe", 0)],
        "no slice read"
    );
}

/// The probe asks the live backend (#4146): one that offered slices up front
/// but learns on connect that it cannot serve them (FTP without
/// `REST STREAM`) answers `-32013`, so the desktop falls back to whole-file
/// transfers before the first slice.
#[tokio::test]
async fn a_backend_that_learns_it_cannot_serve_slices_fails_the_probe() {
    let sessions = FilesSessionManager::new();
    let ftp = FakeBrowser::learning_unsupported("ftp");
    sessions.script("ftp-session", Ok(ftp.clone()));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_READ_RANGE,
        json!({"connection_id": "ftp-session", "path": "", "offset": 0, "length": 0}),
        2,
    )
    .await;
    assert_eq!(
        r["error"]["code"],
        errors::FILE_BROWSING_NOT_SUPPORTED,
        "{r}"
    );
    assert_eq!(*ftp.range_calls.lock().unwrap(), [("probe", 0)]);
}

/// A backend without ranged access answers `-32013` for the probe and for
/// real slices alike, and is never written.
#[tokio::test]
async fn a_backend_without_ranges_is_not_supported() {
    let sessions = FilesSessionManager::new();
    let ftp = FakeBrowser::without_ranges("ftp");
    sessions.script("ftp-session", Ok(ftp.clone()));
    let handler = handler_with(sessions).await;

    for (method, params) in [
        (
            pm::CONNECTION_FILES_READ_RANGE,
            json!({"connection_id": "ftp-session", "path": "/f", "offset": 0, "length": 0}),
        ),
        (
            pm::CONNECTION_FILES_WRITE_RANGE,
            json!({"connection_id": "ftp-session", "path": "/f", "offset": 0, "data": b64(b"x")}),
        ),
    ] {
        let r = dispatch(&handler, method, params, 2).await;
        assert_eq!(
            r["error"]["code"],
            errors::FILE_BROWSING_NOT_SUPPORTED,
            "{method}: {r}"
        );
    }
    assert!(ftp.files.lock().unwrap().is_empty());
}

/// Oversized slices are refused as invalid params before reaching a backend.
#[tokio::test]
async fn oversized_slices_are_invalid() {
    let sessions = FilesSessionManager::new();
    let ssh = FakeBrowser::new("ssh");
    sessions.script("ssh-session", Ok(ssh.clone()));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_READ_RANGE,
        json!({"connection_id": "ssh-session", "path": "/f", "offset": 0,
               "length": MAX_RANGE_BYTES + 1}),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::INVALID_PARAMS, "{r}");

    let big = vec![0u8; MAX_RANGE_BYTES as usize + 1];
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_WRITE_RANGE,
        json!({"connection_id": "ssh-session", "path": "/f", "offset": 0, "data": b64(&big)}),
        3,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::INVALID_PARAMS, "{r}");
    assert!(ssh.range_calls.lock().unwrap().is_empty());
}

// ── write_range exclusive create (#4433) ────────────────────────────

/// A host-level `create_new` write creates a missing file with its data, and
/// the upload then continues with ordinary slices.
#[tokio::test]
async fn an_exclusive_create_claims_a_missing_host_file() {
    let handler = make_handler();
    init_handler(&handler).await;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("new.bin");
    let p = path.to_str().unwrap();

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_WRITE_RANGE,
        json!({"path": p, "offset": 0, "data": b64(b"ab"), "create_new": true}),
        2,
    )
    .await;
    assert!(r.get("error").is_none(), "{r}");
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_WRITE_RANGE,
        json!({"path": p, "offset": 2, "data": b64(b"cd")}),
        3,
    )
    .await;
    assert!(r.get("error").is_none(), "{r}");
    assert_eq!(std::fs::read(&path).unwrap(), b"abcd");
}

/// The agent refuses an exclusive create over an existing file with the typed
/// `-32030` and leaves the file untouched — where a plain offset-0 write
/// would truncate it.
#[tokio::test]
async fn an_exclusive_create_refuses_an_existing_host_file() {
    let handler = make_handler();
    init_handler(&handler).await;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("taken.bin");
    std::fs::write(&path, b"precious").unwrap();

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_WRITE_RANGE,
        json!({"path": path.to_str().unwrap(), "offset": 0, "data": "",
               "create_new": true}),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::FILE_ALREADY_EXISTS, "{r}");
    assert_eq!(std::fs::read(&path).unwrap(), b"precious");
}

/// `create_new` only means something at offset 0; anywhere else it is
/// refused as invalid params before any backend is touched.
#[tokio::test]
async fn an_exclusive_create_past_offset_zero_is_invalid() {
    let sessions = FilesSessionManager::new();
    let ssh = FakeBrowser::new("ssh");
    sessions.script("ssh-session", Ok(ssh.clone()));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_WRITE_RANGE,
        json!({"connection_id": "ssh-session", "path": "/f", "offset": 3,
               "data": b64(b"X"), "create_new": true}),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::INVALID_PARAMS, "{r}");
    assert!(ssh.range_calls.lock().unwrap().is_empty());
}

/// A target without an atomic exclusive create answers `-32013` and is never
/// written: the agent does not emulate one with a check-then-create race.
#[tokio::test]
async fn an_exclusive_create_on_a_backend_without_one_is_not_supported() {
    let sessions = FilesSessionManager::new();
    let ssh = FakeBrowser::new("ssh");
    sessions.script("ssh-session", Ok(ssh.clone()));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_WRITE_RANGE,
        json!({"connection_id": "ssh-session", "path": "/f", "offset": 0,
               "data": b64(b"X"), "create_new": true}),
        2,
    )
    .await;
    assert_eq!(
        r["error"]["code"],
        errors::FILE_BROWSING_NOT_SUPPORTED,
        "{r}"
    );
    assert!(ssh.files.lock().unwrap().is_empty());
}

/// Ownership applies to ranged slices exactly as to every file operation.
#[tokio::test]
async fn ranged_slices_of_a_session_held_elsewhere_are_refused() {
    let sessions = FilesSessionManager::new();
    sessions.script("theirs", Err(SessionProcessError::HeldElsewhere));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_READ_RANGE,
        json!({"connection_id": "theirs", "path": "/etc/shadow", "offset": 0, "length": 16}),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::SESSION_HELD_BY_OTHER, "{r}");
}

/// A host-level copy of a file onto itself — by its own path or a respelled
/// one — is refused and the file keeps every byte; a folder copied into itself
/// is refused and nothing is created (#5325).
#[tokio::test]
async fn a_host_copy_onto_or_into_itself_is_refused() {
    let handler = make_handler();
    init_handler(&handler).await;
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("src");
    std::fs::create_dir(&src).unwrap();
    let file = src.join("f");
    std::fs::write(&file, b"precious").unwrap();
    let f = file.to_str().unwrap();

    let mut id = 2;
    for dest in [file.clone(), src.join(".").join("f")] {
        let r = dispatch(
            &handler,
            pm::CONNECTION_FILES_COPY,
            json!({"src": f, "dest": dest.to_str().unwrap()}),
            id,
        )
        .await;
        id += 1;
        assert_eq!(r["error"]["code"], errors::FILE_OPERATION_FAILED, "{r}");
        let msg = r["error"]["message"].as_str().unwrap_or_default();
        assert!(
            msg.ends_with("refused: source and destination are the same file"),
            "{r}"
        );
        assert_eq!(std::fs::read(&file).unwrap(), b"precious");
    }

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_COPY,
        json!({"src": src.to_str().unwrap(),
               "dest": src.join("copy").to_str().unwrap()}),
        id,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::FILE_OPERATION_FAILED, "{r}");
    let msg = r["error"]["message"].as_str().unwrap_or_default();
    assert!(
        msg.ends_with("refused: the destination is inside the source folder"),
        "{r}"
    );
    let entries: Vec<_> = std::fs::read_dir(&src).unwrap().collect();
    assert_eq!(entries.len(), 1, "nothing created beside f");
}

// ── connection.files.realpath (#5333) ─────────────────────────────

/// The agent host's own files resolve on the host: a symlink alias comes
/// back as its real path, a missing final name through its parent folder.
#[cfg(unix)]
#[tokio::test]
async fn realpath_resolves_on_the_agent_host() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = std::fs::canonicalize(dir.path())
        .unwrap()
        .to_string_lossy()
        .into_owned();
    std::fs::create_dir_all(format!("{root}/data")).unwrap();
    std::fs::write(format!("{root}/data/f"), b"payload").unwrap();
    std::os::unix::fs::symlink(format!("{root}/data"), format!("{root}/link")).unwrap();
    let sessions = FilesSessionManager::new();
    sessions.script(
        "local-session",
        Ok(Arc::new(LocalFileBrowser::new()) as Arc<dyn FileBrowser + Send + Sync>),
    );
    let handler = handler_with(sessions).await;

    for (id, connection_id) in [(2, json!(null)), (3, json!("local-session"))] {
        let r = dispatch(
            &handler,
            pm::CONNECTION_FILES_REALPATH,
            json!({"connection_id": connection_id, "path": format!("{root}/link/f")}),
            id,
        )
        .await;
        assert_eq!(r["result"]["path"], format!("{root}/data/f"), "{r}");
    }
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_REALPATH,
        json!({"connection_id": null, "path": format!("{root}/link/new")}),
        4,
    )
    .await;
    assert_eq!(r["result"]["path"], format!("{root}/data/new"), "{r}");
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_REALPATH,
        json!({"connection_id": null, "path": format!("{root}/nope/x")}),
        5,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::FILE_NOT_FOUND, "{r}");
    assert_eq!(std::fs::read(format!("{root}/data/f")).unwrap(), b"payload");
}

/// A session backend without a resolver answers `FILE_BROWSING_NOT_SUPPORTED`,
/// which the desktop treats like an older agent: it keeps its lexical check.
#[tokio::test]
async fn realpath_on_a_backend_without_a_resolver_is_not_supported() {
    let sessions = FilesSessionManager::new();
    sessions.script("wsl-session", Ok(FakeBrowser::new("wsl")));
    let handler = handler_with(sessions).await;
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_REALPATH,
        json!({"connection_id": "wsl-session", "path": "/srv/x"}),
        2,
    )
    .await;
    assert_eq!(
        r["error"]["code"],
        errors::FILE_BROWSING_NOT_SUPPORTED,
        "{r}"
    );
}

/// Like every `connection.files.*` method, realpath refuses a session this
/// client does not hold, and needs `initialize` first.
#[tokio::test]
async fn realpath_respects_session_ownership() {
    let sessions = FilesSessionManager::new();
    sessions.script("theirs", Err(SessionProcessError::HeldElsewhere));
    let handler = handler_with(sessions).await;
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_REALPATH,
        json!({"connection_id": "theirs", "path": "/srv/x"}),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::SESSION_HELD_BY_OTHER, "{r}");

    let fresh = make_handler();
    let r = dispatch(
        &fresh,
        pm::CONNECTION_FILES_REALPATH,
        json!({"path": "/"}),
        3,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::NOT_INITIALIZED, "{r}");
}

// ── connection.files.truncate (#5736) ─────────────────────────────

#[tokio::test]
async fn initialize_advertises_file_truncate() {
    let handler = make_handler();
    let r = dispatch(&handler, "initialize", init_params(), 1).await;
    assert_eq!(r["result"]["capabilities"]["fileTruncate"], true, "{r}");
}

/// A handler whose `local-session` browses the agent host, like the host-level
/// requests without a `connection_id`.
async fn local_truncate_handler() -> AgentHandler {
    let sessions = FilesSessionManager::new();
    sessions.script(
        "local-session",
        Ok(Arc::new(LocalFileBrowser::new()) as Arc<dyn FileBrowser + Send + Sync>),
    );
    handler_with(sessions).await
}

async fn truncate(handler: &AgentHandler, connection_id: Value, path: &str, length: u64) -> Value {
    dispatch(
        handler,
        pm::CONNECTION_FILES_TRUNCATE,
        json!({"connection_id": connection_id, "path": path, "length": length}),
        7,
    )
    .await
}

/// The happy path, on the agent host and in an agent-hosted local session:
/// the file is cut to `length` and the result reports the size afterwards.
#[tokio::test]
async fn truncate_shortens_a_file_and_reports_its_size() {
    let dir = tempfile::tempdir().expect("tempdir");
    let handler = local_truncate_handler().await;
    for (connection_id, length) in [(json!(null), 6u64), (json!("local-session"), 2)] {
        let path = dir.path().join("partial.bin");
        std::fs::write(&path, b"checkpoint+junk").unwrap();
        let r = truncate(&handler, connection_id, path.to_str().unwrap(), length).await;
        assert_eq!(r["result"]["size"], length, "{r}");
        assert_eq!(
            std::fs::read(&path).unwrap(),
            &b"checkpoint+junk"[..length as usize]
        );
    }
}

/// A length past the current size is refused and the file keeps its bytes:
/// the call never extends (or zero-fills) a file.
#[tokio::test]
async fn truncate_never_extends_a_file() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("f");
    std::fs::write(&path, b"abc").unwrap();
    let handler = local_truncate_handler().await;
    let r = truncate(&handler, json!(null), path.to_str().unwrap(), 4).await;
    assert_eq!(r["error"]["code"], errors::FILE_OPERATION_FAILED, "{r}");
    assert!(
        r["error"]["message"]
            .as_str()
            .unwrap()
            .contains("refusing to extend"),
        "{r}"
    );
    assert_eq!(std::fs::read(&path).unwrap(), b"abc");
}

/// A missing file is `FILE_NOT_FOUND`, and nothing is created in its place.
#[tokio::test]
async fn truncate_of_a_missing_file_is_not_found() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("gone");
    let handler = local_truncate_handler().await;
    let r = truncate(&handler, json!(null), path.to_str().unwrap(), 0).await;
    assert_eq!(r["error"]["code"], errors::FILE_NOT_FOUND, "{r}");
    assert!(!path.exists(), "no file created");
}

/// A symlink in the path's place is never followed out to its target — the
/// file it points at keeps every byte — and a directory is refused too.
#[cfg(unix)]
#[tokio::test]
async fn truncate_refuses_a_symlink_escape_and_a_directory() {
    let outside = tempfile::tempdir().expect("tempdir");
    let secret = outside.path().join("secret");
    std::fs::write(&secret, b"do not cut").unwrap();
    let dir = tempfile::tempdir().expect("tempdir");
    let link = dir.path().join("upload.bin");
    std::os::unix::fs::symlink(&secret, &link).unwrap();
    let handler = local_truncate_handler().await;

    for connection_id in [json!(null), json!("local-session")] {
        let r = truncate(&handler, connection_id, link.to_str().unwrap(), 0).await;
        assert_eq!(r["error"]["code"], errors::FILE_OPERATION_FAILED, "{r}");
        assert!(
            r["error"]["message"]
                .as_str()
                .unwrap()
                .contains("not a regular file"),
            "{r}"
        );
    }
    assert_eq!(std::fs::read(&secret).unwrap(), b"do not cut");

    let r = truncate(&handler, json!(null), dir.path().to_str().unwrap(), 0).await;
    assert_eq!(r["error"]["code"], errors::FILE_OPERATION_FAILED, "{r}");
}

/// A session backend that cannot shorten answers `-32013`, which the desktop
/// reads as "restart the upload from zero"; a backend without ranged access
/// at all answers the same.
#[tokio::test]
async fn truncate_on_a_backend_that_cannot_shorten_is_not_supported() {
    let sessions = FilesSessionManager::new();
    let ftp = FakeBrowser::new("ftp");
    ftp.files
        .lock()
        .unwrap()
        .insert("/f".into(), b"abcdef".to_vec());
    sessions.script("ftp-session", Ok(ftp.clone()));
    sessions.script("old-session", Ok(FakeBrowser::without_ranges("wsl")));
    let handler = handler_with(sessions).await;
    for id in ["ftp-session", "old-session"] {
        let r = truncate(&handler, json!(id), "/f", 2).await;
        assert_eq!(
            r["error"]["code"],
            errors::FILE_BROWSING_NOT_SUPPORTED,
            "{id}: {r}"
        );
    }
    assert_eq!(ftp.files.lock().unwrap()["/f"], b"abcdef");
}

/// Like every `connection.files.*` method, truncate refuses a session this
/// client does not hold, and needs `initialize` first.
#[tokio::test]
async fn truncate_respects_session_ownership() {
    let sessions = FilesSessionManager::new();
    sessions.script("theirs", Err(SessionProcessError::HeldElsewhere));
    let handler = handler_with(sessions).await;
    let r = truncate(&handler, json!("theirs"), "/srv/x", 0).await;
    assert_eq!(r["error"]["code"], errors::SESSION_HELD_BY_OTHER, "{r}");

    let fresh = make_handler();
    let r = dispatch(
        &fresh,
        pm::CONNECTION_FILES_TRUNCATE,
        json!({"path": "/", "length": 0}),
        3,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::NOT_INITIALIZED, "{r}");
}

/// Every file failure keeps its code and message, and carries its cause in
/// `data.file_failure` (protocol 0.47.0, #6611) — so a full disk, a folder
/// where a file was expected, a too-large read or a timeout on the agent host
/// is told apart although each one shares `FILE_OPERATION_FAILED`.
#[test]
fn file_errors_carry_their_cause_in_data() {
    use std::io::{Error as IoError, ErrorKind as K};
    let cases = [
        (
            FileError::NotFound("/a".into()),
            errors::FILE_NOT_FOUND,
            "/a",
            "not_found",
        ),
        (
            FileError::PermissionDenied("/a".into()),
            errors::PERMISSION_DENIED,
            "/a",
            "permission_denied",
        ),
        (
            FileError::AlreadyExists("/a".into()),
            errors::FILE_ALREADY_EXISTS,
            "/a",
            "already_exists",
        ),
        (
            FileError::OperationFailed("odd".into()),
            errors::FILE_OPERATION_FAILED,
            "odd",
            "failed",
        ),
        (
            FileError::TooLarge { size: 9, limit: 8 },
            errors::FILE_OPERATION_FAILED,
            "file too large: 9 bytes exceeds the 8 byte limit",
            "too_large",
        ),
        (
            FileError::NotSupported,
            errors::FILE_BROWSING_NOT_SUPPORTED,
            "File browsing not supported for this connection type",
            "not_supported",
        ),
        (
            FileError::Io(IoError::new(K::StorageFull, "/srv/a: no space")),
            errors::FILE_OPERATION_FAILED,
            "/srv/a: no space",
            "disk_full",
        ),
        (
            FileError::Io(IoError::new(K::IsADirectory, "/srv: is a dir")),
            errors::FILE_OPERATION_FAILED,
            "/srv: is a dir",
            "is_directory",
        ),
        (
            FileError::timed_out("timed out after 30s"),
            errors::FILE_OPERATION_FAILED,
            "timed out after 30s",
            "timeout",
        ),
    ];
    for (error, code, message, slug) in cases {
        let rpc = map_file_error(error);
        assert_eq!(i64::from(rpc.code()), code, "{slug}");
        assert_eq!(rpc.message(), message, "{slug}");
        let data: Value = serde_json::from_str(rpc.data().expect("data").get()).unwrap();
        assert_eq!(data, json!({ "file_failure": slug }));
    }
}

/// End to end through `connection.files.write`: a full disk on an
/// agent-hosted session's backend answers `FILE_OPERATION_FAILED` with
/// `data.file_failure: "disk_full"` (#6611).
#[tokio::test]
async fn a_full_disk_reaches_the_desktop_typed() {
    struct FullDisk;
    #[async_trait::async_trait]
    impl FileBrowser for FullDisk {
        async fn list_dir(&self, _path: &str) -> Result<Vec<FileEntry>, FileError> {
            Ok(Vec::new())
        }
        async fn read_file(&self, _path: &str) -> Result<Vec<u8>, FileError> {
            Ok(Vec::new())
        }
        async fn write_file(&self, path: &str, _data: &[u8]) -> Result<(), FileError> {
            Err(FileError::disk_full(format!("{path}: no space left")))
        }
        async fn delete(&self, _path: &str) -> Result<(), FileError> {
            Ok(())
        }
        async fn rename(&self, _from: &str, _to: &str) -> Result<(), FileError> {
            Ok(())
        }
        async fn stat(&self, _path: &str) -> Result<FileEntry, FileError> {
            Ok(FileEntry::default())
        }
        async fn mkdir(&self, _path: &str) -> Result<(), FileError> {
            Ok(())
        }
        async fn set_permissions(&self, _path: &str, _mode: u32) -> Result<(), FileError> {
            Ok(())
        }
        async fn set_owner(
            &self,
            _path: &str,
            _uid: Option<u32>,
            _gid: Option<u32>,
        ) -> Result<(), FileError> {
            Ok(())
        }
        async fn create_symlink(&self, _target: &str, _link_path: &str) -> Result<(), FileError> {
            Ok(())
        }
        async fn copy(&self, _src: &str, _dest: &str) -> Result<(), FileError> {
            Ok(())
        }
    }
    let sessions = FilesSessionManager::new();
    sessions.script("ssh-session", Ok(Arc::new(FullDisk)));
    let handler = handler_with(sessions).await;
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_WRITE,
        json!({"connection_id": "ssh-session", "path": "/f", "data": b64(b"X")}),
        3,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::FILE_OPERATION_FAILED, "{r}");
    assert_eq!(r["error"]["message"], "/f: no space left", "{r}");
    assert_eq!(r["error"]["data"]["file_failure"], "disk_full", "{r}");
}

/// `connection.files.rename` with `replace` (#7361).
#[path = "files_replace_tests.rs"]
mod replace_tests;

/// Names that are not valid UTF-8, addressed by their raw bytes (#7824).
/// Linux only: APFS refuses such a name.
#[cfg(target_os = "linux")]
#[path = "files_raw_path_tests.rs"]
mod raw_path_tests;

// ── whole-file size contract (#7663) ───────────────────────────────

/// The whole-file read cap: its base64 reply must fit one desktop line.
const WHOLE_READ_CAP: usize = termihub_core::files::MAX_WHOLE_FILE_READ_BYTES as usize;

/// A session holding `path` with `len` bytes.
async fn handler_holding(path: &str, len: usize) -> AgentHandler {
    let sessions = FilesSessionManager::new();
    let ssh = FakeBrowser::new("ssh");
    ssh.files
        .lock()
        .unwrap()
        .insert(path.to_string(), vec![b'x'; len]);
    sessions.script("ssh-session", Ok(ssh));
    handler_with(sessions).await
}

/// A whole-file read over the cap is refused as too large (#7663): its reply
/// would pass the desktop's line cap and drop the whole agent connection.
#[tokio::test]
async fn a_whole_file_read_over_the_cap_is_too_large() {
    let handler = handler_holding("/big.log", WHOLE_READ_CAP + 1).await;
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_READ,
        json!({"connection_id": "ssh-session", "path": "/big.log"}),
        2,
    )
    .await;
    assert_eq!(
        r["error"]["code"],
        errors::FILE_OPERATION_FAILED,
        "no result"
    );
    assert_eq!(r["error"]["data"]["file_failure"], "too_large");
}

/// A read at the cap is answered, and its reply line stays under the
/// desktop's line cap, so the agent connection survives it (#7663).
#[tokio::test]
async fn a_whole_file_read_at_the_cap_fits_one_desktop_line() {
    let handler = handler_holding("/edge.log", WHOLE_READ_CAP).await;
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_READ,
        json!({"connection_id": "ssh-session", "path": "/edge.log"}),
        2,
    )
    .await;
    assert!(r.get("error").is_none(), "answered");
    assert_eq!(r["result"]["size"], WHOLE_READ_CAP as u64);
    let line = serde_json::to_string(&r).unwrap();
    assert!(
        line.len() < termihub_core::ipc::ndjson::MAX_LINE_LEN,
        "a {} byte reply line passes the desktop's cap",
        line.len()
    );
}

/// A whole-file write whose data could not have come in one request line is
/// refused as too large, never written (#7663).
#[tokio::test]
async fn an_oversized_whole_file_write_is_too_large() {
    let sessions = FilesSessionManager::new();
    let ssh = FakeBrowser::new("ssh");
    sessions.script("ssh-session", Ok(ssh.clone()));
    let handler = handler_with(sessions).await;
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_WRITE,
        json!({"connection_id": "ssh-session", "path": "/w", "data": b64(&[7u8; 1024 * 1024])}),
        2,
    )
    .await;
    assert_eq!(
        r["error"]["data"]["file_failure"], "too_large",
        "{}",
        r["error"]
    );
    assert!(ssh.files.lock().unwrap().is_empty(), "nothing written");
}

// ── listing size contract (#7724) ──────────────────────────────────

/// The start of a reply, for an assertion message: a failing listing reply
/// can be tens of MiB.
fn head(reply: &Value) -> String {
    reply.to_string().chars().take(300).collect()
}

/// A session whose backend lists `count` entries under `/huge`, each path
/// padded to `pad` extra bytes.
fn huge_listing(count: usize, pad: usize) -> Arc<FakeBrowser> {
    let ssh = FakeBrowser::new("ssh");
    let padding = "p".repeat(pad);
    {
        let mut files = ssh.files.lock().unwrap();
        for i in 0..count {
            files.insert(format!("/huge/{padding}f{i:06}"), Vec::new());
        }
    }
    ssh
}

/// A listing of 100,000 entries is refused as too large (#7724): its reply
/// line would pass the desktop's line cap and drop the whole agent
/// connection. The refusal fits one line, and the agent keeps answering.
#[tokio::test]
async fn a_listing_of_100k_entries_is_too_large_and_the_link_survives() {
    let sessions = FilesSessionManager::new();
    let ssh = huge_listing(100_000, 0);
    sessions.script("ssh-session", Ok(ssh.clone()));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_LIST,
        json!({"connection_id": "ssh-session", "path": "/huge"}),
        2,
    )
    .await;
    assert_eq!(
        r["error"]["data"]["file_failure"],
        "too_large",
        "{}",
        head(&r)
    );
    let line = serde_json::to_string(&r).unwrap();
    assert!(
        line.len() < termihub_core::ipc::ndjson::MAX_LINE_LEN,
        "a {} byte reply line passes the desktop's cap",
        line.len()
    );

    // The same agent connection answers the next listing.
    ssh.files.lock().unwrap().clear();
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_LIST,
        json!({"connection_id": "ssh-session", "path": "/srv"}),
        3,
    )
    .await;
    let listed: FilesListResult =
        serde_json::from_value(r["result"].clone()).unwrap_or_else(|e| panic!("{e}: {r}"));
    assert_eq!(listed.entries.len(), 1);
}

/// Few entries with very long paths are refused by their size as well: an
/// entry cap alone does not keep the reply under the desktop's line cap.
#[tokio::test]
async fn a_listing_of_few_but_long_entries_is_too_large() {
    let sessions = FilesSessionManager::new();
    sessions.script("ssh-session", Ok(huge_listing(3_000, 6_000)));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_LIST,
        json!({"connection_id": "ssh-session", "path": "/huge"}),
        2,
    )
    .await;
    assert_eq!(
        r["error"]["data"]["file_failure"],
        "too_large",
        "{}",
        head(&r)
    );
    let line = serde_json::to_string(&r).unwrap();
    assert!(line.len() < termihub_core::ipc::ndjson::MAX_LINE_LEN);
}

/// A folder of ordinary size still lists every entry (#7724).
#[tokio::test]
async fn a_listing_of_ordinary_size_is_unchanged() {
    let sessions = FilesSessionManager::new();
    sessions.script("ssh-session", Ok(huge_listing(5_000, 0)));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_LIST,
        json!({"connection_id": "ssh-session", "path": "/huge"}),
        2,
    )
    .await;
    let listed: FilesListResult =
        serde_json::from_value(r["result"].clone()).unwrap_or_else(|e| panic!("{e}: {}", head(&r)));
    // The 5,000 files plus the backend's own marker entry.
    assert_eq!(listed.entries.len(), 5_001);
}

/// Any reply too large for one desktop line becomes an error reply to the
/// same request (#7724): one oversized reply must not drop the agent link.
#[test]
fn an_oversized_reply_becomes_an_error_for_its_request() {
    let cap = termihub_core::ipc::ndjson::MAX_LINE_LEN;
    let request = r#"{"jsonrpc":"2.0","method":"x","id":42}"#;
    let huge = format!(
        r#"{{"jsonrpc":"2.0","result":"{}","id":42}}"#,
        "x".repeat(cap)
    );
    let bounded = super::super::bound_response_line(request, huge);
    assert!(bounded.len() < 1024, "the error reply is small");
    let reply: Value = serde_json::from_str(&bounded).unwrap();
    assert_eq!(reply["id"], 42);
    assert_eq!(reply["error"]["code"], errors::INTERNAL_ERROR);
    assert_eq!(reply["error"]["data"]["file_failure"], "too_large");

    let small = r#"{"jsonrpc":"2.0","result":1,"id":42}"#.to_string();
    assert_eq!(
        super::super::bound_response_line(request, small.clone()),
        small
    );
}

// ── paged listings (#7736) ─────────────────────────────────────────

/// A folder of 120,000 entries lists completely across pages over the
/// agent: each `connection.files.list` reply carries one page and the
/// cursor of the next, and every reply line stays under the desktop's cap.
#[tokio::test]
async fn a_listing_of_120k_entries_lists_completely_across_pages() {
    let sessions = FilesSessionManager::new();
    sessions.script("ssh-session", Ok(huge_listing(120_000, 0)));
    let handler = handler_with(sessions).await;

    let mut names = std::collections::HashSet::new();
    let mut cursor = Value::Null;
    let mut pages = 0;
    loop {
        let mut params = json!({"connection_id": "ssh-session", "path": "/huge", "limit": 50_000});
        if !cursor.is_null() {
            params["cursor"] = cursor.clone();
        }
        let r = dispatch(&handler, pm::CONNECTION_FILES_LIST, params, 10 + pages).await;
        let line = serde_json::to_string(&r).unwrap();
        assert!(
            line.len() < termihub_core::ipc::ndjson::MAX_LINE_LEN,
            "a {} byte reply line passes the desktop's cap",
            line.len()
        );
        let listed: FilesListResult = serde_json::from_value(r["result"].clone())
            .unwrap_or_else(|e| panic!("{e}: {}", head(&r)));
        assert!(listed.entries.len() <= termihub_core::files::MAX_LISTING_ENTRIES);
        for entry in listed.entries {
            assert!(names.insert(entry.path), "an entry is listed twice");
        }
        pages += 1;
        match listed.next_cursor {
            Some(next) => cursor = Value::String(next),
            None => break,
        }
        assert!(pages < 100, "the cursor never ends");
    }
    assert!(pages >= 3, "{pages} pages");
    // The 120,000 files plus the backend's own marker entry.
    assert_eq!(names.len(), 120_001);
}

/// A request without a cursor or limit, as an older desktop sends it, still
/// gets the whole folder in one reply with no cursor, or a refusal when it
/// is over the bound (#7736 keeps #7724's contract).
#[tokio::test]
async fn a_request_without_paging_keeps_the_whole_listing_contract() {
    let sessions = FilesSessionManager::new();
    sessions.script("ssh-session", Ok(huge_listing(5_000, 0)));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_LIST,
        json!({"connection_id": "ssh-session", "path": "/huge"}),
        2,
    )
    .await;
    assert!(r["result"].get("next_cursor").is_none(), "{}", head(&r));
    assert_eq!(r["result"]["entries"].as_array().unwrap().len(), 5_001);
}

/// The dispatcher's own debug log never carries a file's bytes, written or
/// read (#7729): `call_raw` logs every request and response it handles.
#[tokio::test]
async fn the_dispatcher_debug_log_never_carries_file_bytes() {
    const SECRET: &[u8] = b"-----BEGIN OPENSSH PRIVATE KEY----- hunter2";
    let sessions = FilesSessionManager::new();
    sessions.script("ssh-session", Ok(FakeBrowser::new("ssh")));
    let handler = handler_with(sessions).await;

    let capture = crate::io::log_redaction::tests::DebugCapture::start();
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_WRITE,
        json!({"connection_id": "ssh-session", "path": "/k", "data": b64(SECRET)}),
        2,
    )
    .await;
    assert!(r.get("error").is_none(), "{r}");
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_READ,
        json!({"connection_id": "ssh-session", "path": "/k"}),
        3,
    )
    .await;
    assert_eq!(r["result"]["data"], b64(SECRET), "{r}");
    let output = capture.output();

    assert!(output.contains("Dispatching"), "request logged: {output}");
    assert!(output.contains("Response"), "response logged: {output}");
    assert!(!output.contains(&b64(SECRET)), "base64 logged: {output}");
    assert!(!output.contains("hunter2"), "bytes logged: {output}");
}

/// A method name spelled with JSON escapes still names a file write or read,
/// so its bytes stay out of the dispatcher's debug log too (#7781).
#[tokio::test]
async fn the_dispatcher_debug_log_never_carries_file_bytes_for_escaped_methods() {
    const SECRET: &[u8] = b"-----BEGIN OPENSSH PRIVATE KEY----- hunter2";
    let sessions = FilesSessionManager::new();
    sessions.script("ssh-session", Ok(FakeBrowser::new("ssh")));
    let handler = handler_with(sessions).await;
    let escape = |method: &str| method.replace('.', "\\u002e");

    let capture = crate::io::log_redaction::tests::DebugCapture::start();
    let write = format!(
        r#"{{"jsonrpc":"2.0","id":2,"method":"{}","params":{{"connection_id":"ssh-session","path":"/k","data":"{}"}}}}"#,
        escape(pm::CONNECTION_FILES_WRITE),
        b64(SECRET)
    );
    let (r, _) = handler.call_raw(&write).await;
    let r: Value = serde_json::from_str(&r).unwrap();
    assert!(r.get("error").is_none(), "{r}");
    let read = format!(
        r#"{{"jsonrpc":"2.0","id":3,"method":"{}","params":{{"connection_id":"ssh-session","path":"/k"}}}}"#,
        escape(pm::CONNECTION_FILES_READ)
    );
    let (r, _) = handler.call_raw(&read).await;
    let r: Value = serde_json::from_str(&r).unwrap();
    assert_eq!(r["result"]["data"], b64(SECRET), "{r}");
    let output = capture.output();

    assert!(output.contains("Dispatching"), "request logged: {output}");
    assert!(output.contains("Response"), "response logged: {output}");
    assert!(!output.contains(&b64(SECRET)), "base64 logged: {output}");
    assert!(!output.contains("hunter2"), "bytes logged: {output}");
}

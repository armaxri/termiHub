//! End-to-end test of staged uploads into a session an agent opens to
//! another machine (#7370).
//!
//! `file_replace_integration` covers the agent host's own files. A session
//! to another machine runs its file browser in the **session daemon**, which
//! has to forward the replacing rename. This suite drives the real chain:
//!
//! ```text
//! core's ranged transfer executor ⇄ agent worker (--stdio) ⇄ session daemon ⇄ sshd
//! ```
//!
//! - The executor is the one the desktop runs for an agent-hosted upload
//!   (`termihub_core::files::transfer::ranged::run_ranged_transfer`); the test
//!   stands in for the desktop's agent proxy only, turning each call into the
//!   `connection.files.*` request the proxy sends, with the session's id as
//!   `connection_id`.
//! - The worker is the real `termihub-agent --stdio` binary, and the session
//!   daemon the process it spawns for the SSH session.
//! - The "sshd" is core's in-process writable SFTP server
//!   (`termihub_core::backends::ssh::locking_sftp_test_server`, behind the
//!   `ssh-test-support` feature) on a loopback port, offering
//!   `posix-rename@openssh.com` like OpenSSH. It refuses a shell, so the
//!   session is files-only. No Docker.
//!
//! What it proves:
//!
//! - Replace, then Cancel, keeps the original byte for byte: the upload wrote
//!   `.<name>.<id>.termihub-part` on the server, and only that is removed;
//! - a completed upload moves the partial over the destination with one
//!   `posix-rename` and keeps the mode of the file it replaced;
//! - a symbolic link, and a server without `posix-rename`, keep the in-place
//!   write, flagged `inPlace`.
//!
//! Each agent runs with `HOME` pointed at a temp dir whose `known_hosts`
//! trusts only the test server's fixed key.
//!
//! ```sh
//! cargo test -p termihub-agent --test ssh_staged_upload_integration
//! ```

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde_json::{json, Value};
use tempfile::TempDir;
use termihub_core::backends::ssh::ki_test_server::host_public_key_openssh;
use termihub_core::backends::ssh::locking_sftp_test_server::{self, Disk, SharedDisk, TcpServer};
use termihub_core::errors::FileError;
use termihub_core::files::transfer::ranged::{run_ranged_transfer, RangedTransferTarget};
use termihub_core::files::transfer::{
    ProgressSink, TransferDirection, TransferHandle, TransferRegistry, TransferStateTag, CHUNK_SIZE,
};
use termihub_core::files::{FileEntry, RangedFileAccess, ReplacePlan};
use termihub_core::protocol::errors;
use termihub_core::protocol::methods::{
    self as pm, FilesDeleteParams, FilesReadRangeParams, FilesReadRangeResult, FilesRenameParams,
    FilesReplacePlanResult, FilesStatParams, FilesWriteRangeParams,
};

mod common;

use common::daemon_reaper::{session_endpoint_in, DaemonGuard};
use common::parent_death::GuardedSpawn;

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

/// Budget for one step: a create spawns a daemon and runs an SSH handshake.
const STEP_TIMEOUT: Duration = Duration::from_secs(60);

/// The upload's destination on the server.
const DEST: &str = "/srv/a.txt";

const ORIGINAL: &[u8] = b"the original file\n";

/// A real `termihub-agent --stdio` worker with a scratch home.
struct StdioAgent {
    child: Child,
    stdin: ChildStdin,
    lines: Receiver<String>,
    /// Messages read while waiting for something else, in arrival order.
    stash: VecDeque<Value>,
    next_id: u64,
    home: TempDir,
    /// Session daemons to reap if a test fails before closing them.
    daemons: Vec<DaemonGuard>,
}

impl StdioAgent {
    fn spawn(known_hosts: &str) -> Self {
        let home = TempDir::new().expect("temp home");
        let ssh_dir = home.path().join(".ssh");
        std::fs::create_dir_all(&ssh_dir).expect("create .ssh");
        std::fs::write(ssh_dir.join("known_hosts"), known_hosts).expect("write known_hosts");
        let stderr = std::fs::File::create(home.path().join("agent.stderr")).expect("stderr file");

        let mut cmd = Command::new(env!("CARGO_BIN_EXE_termihub-agent"));
        cmd.arg("--stdio")
            // Never the developer's real home, config, state or history.
            // `~/.ssh/known_hosts`: windows resolves `~` from USERPROFILE.
            .env("HOME", home.path())
            .env("USERPROFILE", home.path())
            .env("XDG_CONFIG_HOME", home.path().join(".config"))
            .env("XDG_DATA_HOME", home.path().join(".local/share"))
            .env("XDG_STATE_HOME", home.path().join(".local/state"))
            .env("HISTFILE", home.path().join(".history"))
            // `initialize` must not start a `docker info` child.
            .env("TERMIHUB_AGENT_SKIP_DOCKER_PROBE", "1")
            .envs(common::isolated_registry_env(home.path()))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(stderr);
        let mut child = {
            let _fork = common::fork_guard();
            cmd.spawn_guarded().expect("spawn agent")
        };
        let stdin = child.stdin.take().expect("piped stdin");
        let stdout = child.stdout.take().expect("piped stdout");
        let (tx, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        Self {
            child,
            stdin,
            lines,
            stash: VecDeque::new(),
            next_id: 1,
            home,
            daemons: Vec::new(),
        }
    }

    fn stderr_log(&self) -> String {
        std::fs::read_to_string(self.home.path().join("agent.stderr")).unwrap_or_default()
    }

    /// The first message (stashed or new) matching `pred`; others are stashed.
    fn wait_for(&mut self, what: &str, pred: impl Fn(&Value) -> bool) -> Value {
        if let Some(pos) = self.stash.iter().position(&pred) {
            return self.stash.remove(pos).expect("stashed message");
        }
        let deadline = Instant::now() + STEP_TIMEOUT;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let line = match self.lines.recv_timeout(left) {
                Ok(line) => line,
                Err(e) => panic!(
                    "no {what} from the agent ({e}); agent stderr:\n{}",
                    self.stderr_log()
                ),
            };
            let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if pred(&msg) {
                return msg;
            }
            // Only notifications are worth keeping for a later wait.
            if msg.get("method").is_some() && self.stash.len() < 256 {
                self.stash.push_back(msg);
            }
        }
    }

    fn rpc(&mut self, method: &str, params: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        let line = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        writeln!(self.stdin, "{line}").expect("write to agent");
        self.stdin.flush().expect("flush agent stdin");
        self.wait_for(&format!("response to {method}"), |m| {
            m["id"] == json!(id) && m.get("method").is_none()
        })
    }

    /// `initialize`, then an `ssh` session to the server on `port`. The
    /// server refuses the shell, so the session settles files-only.
    fn open_session(&mut self, port: u16) -> String {
        let init = self.rpc(
            pm::INITIALIZE,
            json!({
                "protocolVersion": "0.24.0",
                "client": "staged-upload-e2e",
                "clientVersion": "0.0.1",
            }),
        );
        assert_eq!(
            init["result"]["capabilities"]["fileReplace"], true,
            "initialize: {init}"
        );
        let created = self.rpc(
            pm::CONNECTION_CREATE,
            json!({
                "type": "ssh",
                "title": "staged-upload",
                "config": {
                    "host": "127.0.0.1",
                    "port": port,
                    "username": "tester",
                    "authMethod": "password",
                    "password": "any",
                    "shellIntegration": false,
                    "enableMonitoring": false,
                },
            }),
        );
        let session_id = created["result"]["session_id"]
            .as_str()
            .unwrap_or_else(|| panic!("create failed: {created}"))
            .to_string();
        if let Some(guard) =
            DaemonGuard::discover(&session_endpoint_in(self.home.path(), &session_id))
        {
            self.daemons.push(guard);
        }
        self.wait_for("connection.filesOnly", |m| {
            m["method"] == pm::CONNECTION_FILES_ONLY && m["params"]["session_id"] == session_id
        });
        // File requests are served to the client that holds the session.
        let attach = self.rpc(pm::CONNECTION_ATTACH, json!({"session_id": session_id}));
        assert!(attach["result"].is_object(), "attach failed: {attach}");
        session_id
    }
}

impl Drop for StdioAgent {
    fn drop(&mut self) {
        // Kill by the exact PID we spawned; session daemons are reaped by
        // their `DaemonGuard`s (endpoint-verified PIDs) as `daemons` drops.
        let _ = self.child.kill();
        let _ = self.child.wait();
        drop(DaemonGuard::discover(&common::isolated_registry_endpoint(
            self.home.path(),
        )));
    }
}

/// The session's files, as the desktop's proxy reaches them: every call is
/// one `connection.files.*` request carrying the session's id.
struct SessionFiles {
    agent: Arc<Mutex<StdioAgent>>,
    session: String,
    /// Every request sent, as `(method, params)`.
    sent: Mutex<Vec<(String, Value)>>,
    /// Number of `write_range` calls so far.
    writes: AtomicUsize,
    /// Park every `write_range` from this (1-based) call on forever — the
    /// point a test cancels at. `0` never parks.
    park_write_from: AtomicUsize,
}

impl SessionFiles {
    fn connection(&self) -> Option<String> {
        Some(self.session.clone())
    }

    /// One request on the blocking pool, its error typed by its code as the
    /// desktop types it.
    async fn call(
        &self,
        method: &'static str,
        params: impl serde::Serialize,
    ) -> Result<Value, FileError> {
        let params = serde_json::to_value(params).expect("params");
        self.sent
            .lock()
            .unwrap()
            .push((method.to_string(), params.clone()));
        let agent = self.agent.clone();
        let resp = tokio::task::spawn_blocking(move || agent.lock().unwrap().rpc(method, params))
            .await
            .expect("agent request");
        let Some(error) = resp.get("error") else {
            return Ok(resp["result"].clone());
        };
        let message = error["message"].as_str().unwrap_or_default().to_string();
        Err(match error["code"].as_i64().unwrap_or_default() {
            errors::FILE_NOT_FOUND => FileError::NotFound(message),
            errors::FILE_BROWSING_NOT_SUPPORTED => FileError::NotSupported,
            errors::PERMISSION_DENIED => FileError::PermissionDenied(message),
            _ => FileError::OperationFailed(message),
        })
    }

    /// The methods sent so far, a rename plan marked as such.
    fn methods(&self) -> Vec<String> {
        self.sent
            .lock()
            .unwrap()
            .iter()
            .map(|(method, params)| match params["plan"] == true {
                true => format!("{method}:plan"),
                false => method.clone(),
            })
            .collect()
    }
}

#[async_trait::async_trait]
impl RangedFileAccess for SessionFiles {
    async fn read_range(&self, path: &str, offset: u64, len: u32) -> Result<Vec<u8>, FileError> {
        let params = FilesReadRangeParams {
            connection_id: self.connection(),
            path: path.to_string(),
            offset,
            length: len,
        };
        let reply = self.call(pm::CONNECTION_FILES_READ_RANGE, params).await?;
        let parsed: FilesReadRangeResult = serde_json::from_value(reply).expect("read reply");
        Ok(B64.decode(parsed.data).expect("base64"))
    }

    async fn write_range(&self, path: &str, offset: u64, data: &[u8]) -> Result<(), FileError> {
        let call = self.writes.fetch_add(1, Ordering::SeqCst) + 1;
        let park_from = self.park_write_from.load(Ordering::SeqCst);
        if park_from != 0 && call >= park_from {
            std::future::pending::<()>().await;
        }
        let params = FilesWriteRangeParams {
            connection_id: self.connection(),
            path: path.to_string(),
            offset,
            data: B64.encode(data),
            create_new: false,
        };
        self.call(pm::CONNECTION_FILES_WRITE_RANGE, params)
            .await
            .map(|_| ())
    }
}

#[async_trait::async_trait]
impl RangedTransferTarget for SessionFiles {
    async fn stat(&self, path: &str) -> Result<FileEntry, FileError> {
        let params = FilesStatParams {
            connection_id: self.connection(),
            path: path.to_string(),
        };
        let reply = self.call(pm::CONNECTION_FILES_STAT, params).await?;
        Ok(serde_json::from_value(reply).expect("stat reply"))
    }

    async fn remove_file(&self, path: &str) -> Result<(), FileError> {
        let params = FilesDeleteParams {
            connection_id: self.connection(),
            path: path.to_string(),
            is_directory: false,
        };
        self.call(pm::CONNECTION_FILES_DELETE, params)
            .await
            .map(|_| ())
    }

    async fn plan_replace(&self, dest: &str, partial: &str) -> Result<ReplacePlan, FileError> {
        let params = FilesRenameParams::replace_plan(self.connection(), dest, partial);
        let reply = self.call(pm::CONNECTION_FILES_RENAME, params).await?;
        let plan: FilesReplacePlanResult = serde_json::from_value(reply).expect("plan reply");
        Ok(plan.into())
    }

    async fn replace(&self, partial: &str, dest: &str) -> Result<(), FileError> {
        let params = FilesRenameParams::replace(self.connection(), partial, dest);
        self.call(pm::CONNECTION_FILES_RENAME, params)
            .await
            .map(|_| ())
    }
}

/// The server, an agent with an SSH session to it, and a local source.
struct Fixture {
    disk: SharedDisk,
    target: Arc<SessionFiles>,
    dir: TempDir,
    registry: TransferRegistry,
    // Dropped last: the agent and its daemon go before the server.
    _server: TcpServer,
}

impl Fixture {
    /// A server holding [`ORIGINAL`] at [`DEST`] with mode `0o640`, changed
    /// by `setup`.
    async fn start(setup: impl FnOnce(&mut Disk)) -> Self {
        let mut disk = Disk::default();
        disk.posix_rename = true;
        disk.files.insert(DEST.to_string(), ORIGINAL.to_vec());
        disk.modes.insert(DEST.to_string(), 0o640);
        setup(&mut disk);
        let disk: SharedDisk = Arc::new(Mutex::new(disk));
        let server = locking_sftp_test_server::serve_tcp(&disk)
            .await
            .expect("start the sftp server");
        let port = server.addr.port();
        let known_hosts = format!("[127.0.0.1]:{port} {}\n", host_public_key_openssh());
        let (agent, session) = tokio::task::spawn_blocking(move || {
            let mut agent = StdioAgent::spawn(&known_hosts);
            let session = agent.open_session(port);
            (agent, session)
        })
        .await
        .expect("open the session");
        Self {
            disk,
            target: Arc::new(SessionFiles {
                agent: Arc::new(Mutex::new(agent)),
                session,
                sent: Mutex::new(Vec::new()),
                writes: AtomicUsize::new(0),
                park_write_from: AtomicUsize::new(0),
            }),
            dir: TempDir::new().expect("temp dir"),
            registry: TransferRegistry::new(),
            _server: server,
        }
    }

    /// Start the upload `id` of `data` to [`DEST`].
    fn upload(&self, id: &str, data: &[u8]) -> (Arc<TransferHandle>, tokio::task::JoinHandle<()>) {
        let local = self.dir.path().join("source.bin");
        std::fs::write(&local, data).expect("write source");
        let handle = self.registry.enqueue(
            id,
            &self.target.session,
            TransferDirection::Upload,
            "a.txt",
            DEST,
            0,
        );
        let sink: ProgressSink = Arc::new(|_| {});
        let task = tokio::spawn(run_ranged_transfer(
            self.target.clone(),
            TransferDirection::Upload,
            DEST.to_string(),
            local.to_string_lossy().into_owned(),
            handle.clone(),
            self.registry.clone(),
            sink,
            0,
        ));
        (handle, task)
    }

    /// The server's file at `path`.
    fn remote(&self, path: &str) -> Option<Vec<u8>> {
        self.disk.lock().expect("disk").files.get(path).cloned()
    }

    /// The paths on the server, sorted.
    fn remote_paths(&self) -> Vec<String> {
        let mut paths: Vec<String> = self
            .disk
            .lock()
            .expect("disk")
            .files
            .keys()
            .cloned()
            .collect();
        paths.sort();
        paths
    }

    /// The `posix-rename` requests the server served.
    fn renames(&self) -> Vec<(String, String)> {
        self.disk.lock().expect("disk").renames.clone()
    }
}

fn content(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i % 251) as u8).collect()
}

/// The partial the upload `id` to [`DEST`] writes.
fn partial_path(id: &str) -> String {
    termihub_core::files::partial::remote_partial_path(DEST, id)
}

async fn wait_for(what: &str, cond: impl Fn() -> bool) {
    let deadline = Instant::now() + STEP_TIMEOUT;
    while !cond() {
        assert!(Instant::now() < deadline, "timed out: {what}");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

/// Replace, then Cancel, mid-upload into an agent-hosted SSH session: the
/// original keeps every byte, and the only thing removed is the upload's own
/// partial. Before #7370 the session answered `-32013` to the plan and the
/// first chunk truncated the original.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replace_then_cancel_keeps_the_original_on_an_ssh_session() {
    let fixture = Fixture::start(|_| {}).await;
    // One chunk lands in the partial; the second never leaves the desktop.
    fixture.target.park_write_from.store(2, Ordering::SeqCst);

    let (handle, task) = fixture.upload("cancelme", &content(CHUNK_SIZE * 3));
    wait_for("the second chunk", || {
        fixture.target.writes.load(Ordering::SeqCst) >= 2
    })
    .await;

    let partial = partial_path("cancelme");
    assert!(!handle.snapshot().in_place, "the upload is staged");
    assert_eq!(
        fixture.remote(DEST).as_deref(),
        Some(ORIGINAL),
        "untouched mid-upload"
    );
    assert_eq!(
        fixture.remote(&partial).map(|data| data.len()),
        Some(CHUNK_SIZE),
        "the first chunk is in the partial: {:?}",
        fixture.remote_paths()
    );

    assert!(fixture.registry.cancel("cancelme"));
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
    assert_eq!(fixture.remote(DEST).as_deref(), Some(ORIGINAL));
    assert_eq!(fixture.remote_paths(), [DEST], "only the partial went");
    assert!(fixture.renames().is_empty(), "nothing was moved");
}

/// A completed upload moves the partial over the destination with one
/// `posix-rename` and keeps the mode of the file it replaced.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_completed_upload_is_swapped_into_place_on_an_ssh_session() {
    let fixture = Fixture::start(|_| {}).await;
    let data = content(CHUNK_SIZE + 77);

    let (handle, task) = fixture.upload("swap", &data);
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert!(!handle.snapshot().in_place);
    assert_eq!(fixture.remote(DEST), Some(data));
    assert_eq!(fixture.remote_paths(), [DEST], "no partial left");
    assert_eq!(
        fixture.renames(),
        [(partial_path("swap"), DEST.to_string())],
        "one rename over the destination"
    );
    assert_eq!(
        fixture.disk.lock().expect("disk").modes.get(DEST).copied(),
        Some(0o640),
        "the mode of the replaced file"
    );
    let methods = fixture.target.methods();
    assert_eq!(
        methods.first().map(String::as_str),
        Some("connection.files.rename:plan"),
        "planned before the first byte: {methods:?}"
    );
    assert_eq!(
        methods.last().map(String::as_str),
        Some("connection.files.rename"),
        "{methods:?}"
    );
}

/// A symbolic link is never replaced by a rename: the session says "in
/// place", no partial is created and nothing is renamed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_symlink_destination_is_written_in_place_on_an_ssh_session() {
    let fixture = Fixture::start(|disk| {
        disk.symlinks.insert(DEST.to_string());
    })
    .await;
    let data = content(CHUNK_SIZE + 5);

    let (handle, task) = fixture.upload("link", &data);
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert!(handle.snapshot().in_place, "flagged as written in place");
    assert_eq!(fixture.remote(DEST), Some(data));
    assert_eq!(fixture.remote_paths(), [DEST]);
    assert!(fixture.renames().is_empty());
}

/// A server without `posix-rename@openssh.com` cannot replace a file in one
/// step: the upload writes in place, as before, and a cancel keeps the file
/// that was there (partly written) instead of deleting it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_server_without_posix_rename_keeps_the_in_place_write() {
    let fixture = Fixture::start(|disk| disk.posix_rename = false).await;
    fixture.target.park_write_from.store(2, Ordering::SeqCst);

    let (handle, task) = fixture.upload("inplace", &content(CHUNK_SIZE * 3));
    wait_for("the second chunk", || {
        fixture.target.writes.load(Ordering::SeqCst) >= 2
    })
    .await;
    assert!(handle.snapshot().in_place, "flagged as written in place");

    assert!(fixture.registry.cancel("inplace"));
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
    assert_eq!(
        fixture.remote_paths(),
        [DEST],
        "a file that was already there is not deleted"
    );
}

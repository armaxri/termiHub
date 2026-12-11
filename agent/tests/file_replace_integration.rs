//! End-to-end test of staged uploads through an agent (#7361).
//!
//! The pieces have unit coverage with a double on the far side. This suite
//! drives the **real** chain instead:
//!
//! ```text
//! core's ranged transfer executor ⇄ termihub-agent --stdio ⇄ the real filesystem
//! ```
//!
//! The executor is the one the desktop runs for an agent-hosted upload
//! (`termihub_core::files::transfer::ranged::run_ranged_transfer`); the test
//! stands in for the desktop's agent proxy only, turning each
//! `RangedTransferTarget` call into the `connection.files.*` request the
//! proxy sends. The agent is the real binary, started with `HOME` and the XDG
//! folders pointed at a scratch dir, and writes real files in a temp folder.
//!
//! What it proves on a real filesystem:
//!
//! - Replace, then Cancel, keeps the original byte for byte: the upload wrote
//!   `.<name>.<id>.termihub-part`, and only that partial is removed;
//! - a completed upload replaces the file with `rename(2)` (a new inode) and
//!   keeps the permission bits of the file it replaced;
//! - a symbolic link and a file with another hard link are written in place,
//!   so the link and the other name still lead to the new content;
//! - a desktop that does not see `fileReplace` (an agent from before protocol
//!   0.57.0) never sends `replace` and writes in place, as before.
//!
//! Unix only: the assertions are about modes, inodes and links.
//!
//! ```sh
//! cargo test -p termihub-agent --test file_replace_integration
//! ```

#![cfg(unix)]

use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Value};
use tempfile::TempDir;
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

use common::daemon_reaper::DaemonGuard;
use common::parent_death::GuardedSpawn;

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

/// Budget for one response. Generous for a loaded runner; a passing run
/// returns as soon as the agent answers.
const STEP_TIMEOUT: Duration = Duration::from_secs(60);

const ORIGINAL: &[u8] = b"the original file\n";

/// A real `termihub-agent --stdio` worker with a scratch home.
struct StdioAgent {
    child: Child,
    stdin: ChildStdin,
    lines: Receiver<String>,
    next_id: u64,
    home: TempDir,
}

impl StdioAgent {
    fn spawn() -> Self {
        let home = TempDir::new().expect("temp home");
        let stderr = std::fs::File::create(home.path().join("agent.stderr")).expect("stderr file");
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_termihub-agent"));
        cmd.arg("--stdio")
            // Never the developer's real home, config, state or history.
            .env("HOME", home.path())
            .env("XDG_CONFIG_HOME", home.path().join(".config"))
            .env("XDG_DATA_HOME", home.path().join(".local/share"))
            .env("XDG_STATE_HOME", home.path().join(".local/state"))
            .env("HISTFILE", home.path().join(".history"))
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
            next_id: 1,
            home,
        }
    }

    fn stderr_log(&self) -> String {
        std::fs::read_to_string(self.home.path().join("agent.stderr")).unwrap_or_default()
    }

    /// Send one request and wait for its response; notifications are skipped.
    fn rpc(&mut self, method: &str, params: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        let line = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        writeln!(self.stdin, "{line}").expect("write to agent");
        self.stdin.flush().expect("flush agent stdin");
        loop {
            let line = match self.lines.recv_timeout(STEP_TIMEOUT) {
                Ok(line) => line,
                Err(e) => panic!(
                    "no response to {method} ({e}); agent stderr:\n{}",
                    self.stderr_log()
                ),
            };
            let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if msg["id"] == json!(id) && msg.get("method").is_none() {
                return msg;
            }
        }
    }

    /// `initialize`; returns the capabilities the agent advertises.
    fn initialize(&mut self) -> Value {
        let resp = self.rpc(
            "initialize",
            json!({
                "protocolVersion": "0.24.0",
                "client": "file-replace-e2e",
                "clientVersion": "0.0.1",
            }),
        );
        assert!(resp.get("error").is_none(), "initialize: {resp}");
        resp["result"]["capabilities"].clone()
    }
}

impl Drop for StdioAgent {
    fn drop(&mut self) {
        // Kill by the exact PID we spawned.
        let _ = self.child.kill();
        let _ = self.child.wait();
        // The isolated registry lives in `home`; reap it by the PID serving it.
        drop(DaemonGuard::discover(&common::isolated_registry_endpoint(
            self.home.path(),
        )));
    }
}

/// The agent host's own files, as the desktop's proxy reaches them: every
/// call is one `connection.files.*` request without a `connection_id`.
struct AgentFiles {
    agent: Arc<Mutex<StdioAgent>>,
    /// What the desktop reads from `capabilities.fileReplace`. `false` stands
    /// for an agent from before protocol 0.57.0: it is never sent `replace`.
    file_replace: bool,
    /// Every request sent, as `(method, params)`.
    sent: Mutex<Vec<(String, Value)>>,
    /// Number of `write_range` calls so far.
    writes: AtomicUsize,
    /// Park every `write_range` from this (1-based) call on forever — the
    /// point a test cancels at. `0` never parks.
    park_write_from: AtomicUsize,
}

impl AgentFiles {
    fn new(agent: Arc<Mutex<StdioAgent>>, file_replace: bool) -> Arc<Self> {
        Arc::new(Self {
            agent,
            file_replace,
            sent: Mutex::new(Vec::new()),
            writes: AtomicUsize::new(0),
            park_write_from: AtomicUsize::new(0),
        })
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
impl RangedFileAccess for AgentFiles {
    async fn read_range(&self, path: &str, offset: u64, len: u32) -> Result<Vec<u8>, FileError> {
        let params = FilesReadRangeParams {
            connection_id: None,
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
            connection_id: None,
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
impl RangedTransferTarget for AgentFiles {
    async fn stat(&self, path: &str) -> Result<FileEntry, FileError> {
        let params = FilesStatParams {
            connection_id: None,
            path: path.to_string(),
        };
        let reply = self.call(pm::CONNECTION_FILES_STAT, params).await?;
        Ok(serde_json::from_value(reply).expect("stat reply"))
    }

    async fn remove_file(&self, path: &str) -> Result<(), FileError> {
        let params = FilesDeleteParams {
            connection_id: None,
            path: path.to_string(),
            is_directory: false,
        };
        self.call(pm::CONNECTION_FILES_DELETE, params)
            .await
            .map(|_| ())
    }

    async fn plan_replace(&self, dest: &str, partial: &str) -> Result<ReplacePlan, FileError> {
        if !self.file_replace {
            return Err(FileError::NotSupported);
        }
        let params = FilesRenameParams::replace_plan(None, dest, partial);
        let reply = self.call(pm::CONNECTION_FILES_RENAME, params).await?;
        let plan: FilesReplacePlanResult = serde_json::from_value(reply).expect("plan reply");
        Ok(plan.into())
    }

    async fn replace(&self, partial: &str, dest: &str) -> Result<(), FileError> {
        if !self.file_replace {
            return Err(FileError::NotSupported);
        }
        let params = FilesRenameParams::replace(None, partial, dest);
        self.call(pm::CONNECTION_FILES_RENAME, params)
            .await
            .map(|_| ())
    }
}

/// A running agent, a remote folder holding `a.txt`, and a local source.
struct Fixture {
    agent: Arc<Mutex<StdioAgent>>,
    capabilities: Value,
    /// Holds the remote folder and the local source.
    dir: TempDir,
    registry: TransferRegistry,
}

impl Fixture {
    fn start() -> Self {
        let mut agent = StdioAgent::spawn();
        let capabilities = agent.initialize();
        let dir = TempDir::new().expect("temp dir");
        std::fs::create_dir(dir.path().join("remote")).expect("remote folder");
        Self {
            agent: Arc::new(Mutex::new(agent)),
            capabilities,
            dir,
            registry: TransferRegistry::new(),
        }
    }

    fn remote_dir(&self) -> PathBuf {
        self.dir.path().join("remote")
    }

    /// The upload's destination on the agent host.
    fn dest(&self) -> PathBuf {
        self.remote_dir().join("a.txt")
    }

    /// The names in the remote folder, sorted.
    fn remote_names(&self) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(self.remote_dir())
            .expect("read remote folder")
            .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    fn local_source(&self, data: &[u8]) -> String {
        let local = self.dir.path().join("source.bin");
        std::fs::write(&local, data).expect("write source");
        local.to_string_lossy().into_owned()
    }

    fn target(&self, file_replace: bool) -> Arc<AgentFiles> {
        AgentFiles::new(self.agent.clone(), file_replace)
    }

    /// Start the upload `id` of `data` to [`dest`](Self::dest).
    fn upload(
        &self,
        target: &Arc<AgentFiles>,
        id: &str,
        data: &[u8],
    ) -> (Arc<TransferHandle>, tokio::task::JoinHandle<()>) {
        let dest = self.dest().to_string_lossy().into_owned();
        let handle = self.registry.enqueue(
            id,
            "agent-host",
            TransferDirection::Upload,
            "a.txt",
            &dest,
            0,
        );
        let sink: ProgressSink = Arc::new(|_| {});
        let task = tokio::spawn(run_ranged_transfer(
            target.clone(),
            TransferDirection::Upload,
            dest,
            self.local_source(data),
            handle.clone(),
            self.registry.clone(),
            sink,
            0,
        ));
        (handle, task)
    }
}

fn content(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i % 251) as u8).collect()
}

fn mode(path: &Path) -> u32 {
    std::fs::metadata(path)
        .expect("metadata")
        .permissions()
        .mode()
        & 0o7777
}

fn chmod(path: &Path, mode: u32) {
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).expect("chmod");
}

fn inode(path: &Path) -> u64 {
    std::fs::metadata(path).expect("metadata").ino()
}

/// The partial the upload `id` to `dest` writes.
fn partial_name(id: &str) -> String {
    let path = termihub_core::files::partial::remote_partial_path("a.txt", id);
    path.rsplit('/').next().expect("name").to_string()
}

async fn wait_for(what: &str, cond: impl Fn() -> bool) {
    let deadline = std::time::Instant::now() + STEP_TIMEOUT;
    while !cond() {
        assert!(std::time::Instant::now() < deadline, "timed out: {what}");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

/// The real agent advertises the replacing rename.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_agent_advertises_file_replace() {
    let fixture = Fixture::start();
    assert_eq!(fixture.capabilities["fileReplace"], true);
}

/// Replace, then Cancel, mid-upload: the original keeps every byte and its
/// mode, and the only thing removed is the upload's own partial.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replace_then_cancel_keeps_the_original() {
    let fixture = Fixture::start();
    let dest = fixture.dest();
    std::fs::write(&dest, ORIGINAL).unwrap();
    chmod(&dest, 0o640);
    let target = fixture.target(true);
    // One chunk lands in the partial; the second never leaves the desktop.
    target.park_write_from.store(2, Ordering::SeqCst);

    let (handle, task) = fixture.upload(&target, "cancelme", &content(CHUNK_SIZE * 3));
    wait_for("the second chunk", || {
        target.writes.load(Ordering::SeqCst) >= 2
    })
    .await;

    let partial = fixture.remote_dir().join(partial_name("cancelme"));
    assert!(!handle.snapshot().in_place, "the upload is staged");
    assert_eq!(
        std::fs::read(&dest).unwrap(),
        ORIGINAL,
        "untouched mid-upload"
    );
    assert_eq!(
        std::fs::metadata(&partial).expect("the partial").len(),
        CHUNK_SIZE as u64
    );

    assert!(fixture.registry.cancel("cancelme"));
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
    assert_eq!(std::fs::read(&dest).unwrap(), ORIGINAL);
    assert_eq!(mode(&dest), 0o640);
    assert_eq!(
        fixture.remote_names(),
        vec!["a.txt"],
        "only the partial went"
    );
}

/// A completed upload swaps the new file in with a rename and keeps the
/// permission bits of the file it replaced.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_replace_keeps_the_mode_of_the_original() {
    let fixture = Fixture::start();
    let dest = fixture.dest();
    std::fs::write(&dest, ORIGINAL).unwrap();
    chmod(&dest, 0o750);
    let before = inode(&dest);
    let data = content(CHUNK_SIZE + 77);
    let target = fixture.target(true);

    let (handle, task) = fixture.upload(&target, "swap", &data);
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert!(!handle.snapshot().in_place);
    assert_eq!(std::fs::read(&dest).unwrap(), data);
    assert_eq!(mode(&dest), 0o750, "the mode of the replaced file");
    assert_ne!(inode(&dest), before, "replaced by a rename, not rewritten");
    assert_eq!(fixture.remote_names(), vec!["a.txt"], "no partial left");
    let methods = target.methods();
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

/// An upload to a name that is free is staged too: a cancel leaves nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cancelled_upload_to_a_new_name_leaves_nothing() {
    let fixture = Fixture::start();
    let target = fixture.target(true);
    target.park_write_from.store(2, Ordering::SeqCst);

    let (handle, task) = fixture.upload(&target, "newname", &content(CHUNK_SIZE * 3));
    wait_for("the second chunk", || {
        target.writes.load(Ordering::SeqCst) >= 2
    })
    .await;
    assert_eq!(fixture.remote_names(), vec![partial_name("newname")]);
    assert!(fixture.registry.cancel("newname"));
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
    assert!(fixture.remote_names().is_empty());
}

/// A symbolic link is never replaced by a rename: the agent says "in place",
/// the upload writes through the link, and the link survives.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_symlink_destination_is_written_in_place() {
    let fixture = Fixture::start();
    let real = fixture.remote_dir().join("real.txt");
    std::fs::write(&real, ORIGINAL).unwrap();
    std::os::unix::fs::symlink(&real, fixture.dest()).unwrap();
    let data = content(CHUNK_SIZE + 5);
    let target = fixture.target(true);

    let (handle, task) = fixture.upload(&target, "link", &data);
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert!(handle.snapshot().in_place, "flagged as written in place");
    assert!(fixture.dest().is_symlink(), "the link is still a link");
    assert_eq!(std::fs::read(&real).unwrap(), data);
    assert_eq!(fixture.remote_names(), vec!["a.txt", "real.txt"]);
}

/// A file with another hard link is written in place, so its other name
/// still leads to the same, new content.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_hard_linked_destination_is_written_in_place() {
    let fixture = Fixture::start();
    let dest = fixture.dest();
    let twin = fixture.remote_dir().join("twin.txt");
    std::fs::write(&dest, ORIGINAL).unwrap();
    std::fs::hard_link(&dest, &twin).unwrap();
    let data = content(CHUNK_SIZE + 5);
    let target = fixture.target(true);

    let (handle, task) = fixture.upload(&target, "twin", &data);
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert!(handle.snapshot().in_place);
    assert_eq!(std::fs::read(&twin).unwrap(), data, "both names, one file");
    assert_eq!(inode(&dest), inode(&twin));
}

/// A desktop that does not see `fileReplace` — an agent from before protocol
/// 0.57.0 — never sends `replace`: the upload writes the destination in
/// place, as it always did, and a cancel keeps the file that was there.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_agent_without_the_capability_falls_back_to_in_place() {
    let fixture = Fixture::start();
    let dest = fixture.dest();
    std::fs::write(&dest, ORIGINAL).unwrap();
    let before = inode(&dest);
    let target = fixture.target(false);
    target.park_write_from.store(2, Ordering::SeqCst);

    let (handle, task) = fixture.upload(&target, "oldagent", &content(CHUNK_SIZE * 3));
    wait_for("the second chunk", || {
        target.writes.load(Ordering::SeqCst) >= 2
    })
    .await;

    assert!(handle.snapshot().in_place, "flagged as written in place");
    assert_eq!(fixture.remote_names(), vec!["a.txt"], "no partial");
    assert_eq!(
        std::fs::metadata(&dest).unwrap().len(),
        CHUNK_SIZE as u64,
        "the first chunk went into the destination itself"
    );
    assert!(fixture.registry.cancel("oldagent"));
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
    assert_eq!(inode(&dest), before, "the file that was there is kept");
    let methods = target.methods();
    assert!(
        methods
            .iter()
            .all(|m| !m.starts_with(pm::CONNECTION_FILES_RENAME)),
        "never asked to rename: {methods:?}"
    );
}

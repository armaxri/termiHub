//! Tests for the FTP executor's resume and relaunch-after-restart (#3206).
//!
//! They drive [`run_ftp_transfer`] with a real `suppaftp` client against the
//! in-process mock server ([`MockFtpServer`]), so each server shape the resume
//! logic must handle — `REST STREAM` and `MDTM` advertised, no `REST`, no
//! `MDTM`, no `FEAT` at all — is exercised without the Docker fixture. A
//! relaunch is reproduced the way the desktop does it: the handle is
//! registered with the persisted total and seeded with the persisted source
//! mtime, and the executor is started from the persisted resume offset.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use super::*;
use crate::backends::ftp::mock_server::{MockFtpOptions, MockFtpServer, MockTransfer};
use crate::backends::ftp::FtpServerCaps;
use crate::files::transfer::{
    TransferDirection, TransferProgress, TransferState, TransferStateTag, CHUNK_SIZE,
};

const REMOTE: &str = "/pub/data.bin";
/// `MDTM` timestamp of the source, and the same instant in Unix seconds.
const MTIME: &str = "20240101120000";
const MTIME_SECS: u64 = 1_704_110_400;
/// A later `MDTM`: the source was rewritten while the app was closed.
const LATER_MTIME: &str = "20240101120500";

/// Deterministic, non-repeating-per-chunk test content.
fn content(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i % 251) as u8).collect()
}

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// Where the download `id` to `local` keeps its bytes until it is done (#7299).
fn part_of(local: &Path, id: &str) -> std::path::PathBuf {
    crate::files::partial::partial_path(local, id)
}

/// A sink recording every emitted progress event.
fn recording_sink() -> (ProgressSink, Arc<Mutex<Vec<TransferProgress>>>) {
    let events = Arc::new(Mutex::new(Vec::new()));
    let rec = events.clone();
    let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
        rec.lock().expect("lock").push(p.clone());
    });
    (sink, events)
}

fn messages(events: &Arc<Mutex<Vec<TransferProgress>>>) -> Vec<String> {
    events
        .lock()
        .expect("lock")
        .iter()
        .filter_map(|p| p.message.clone())
        .collect()
}

/// Register a transfer the way a relaunch does: with the persisted total, and
/// seeded with the persisted source mtime.
fn relaunch_handle(
    reg: &TransferRegistry,
    id: &str,
    direction: TransferDirection,
    total: u64,
    persisted_mtime: Option<u64>,
) -> Arc<TransferHandle> {
    let handle = reg.enqueue(id, "ftp-session", direction, "data.bin", REMOTE, total);
    handle.set_source_mtime(persisted_mtime);
    handle
}

fn retr(offset: u64) -> MockTransfer {
    MockTransfer {
        command: "RETR",
        path: REMOTE.to_string(),
        offset,
    }
}

fn stor(offset: u64) -> MockTransfer {
    MockTransfer {
        command: "STOR",
        path: REMOTE.to_string(),
        offset,
    }
}

/// The local file's mtime as the executor's local fingerprint reports it.
fn local_mtime(path: &Path) -> Option<u64> {
    std::fs::metadata(path)
        .ok()?
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_nanos()).ok())
}

/// A download relaunched from its checkpoint: a mock server with `options`
/// serving `served` (at `mtime`), the download's partial holding `partial`, and a
/// handle carrying the persisted `total` / `persisted_mtime`. Returns the
/// server, the final local bytes, the handle and the recorded events.
async fn relaunch_download(
    options: MockFtpOptions,
    served: &[u8],
    mtime: &str,
    partial: &[u8],
    total: u64,
    persisted_mtime: Option<u64>,
) -> (
    MockFtpServer,
    Vec<u8>,
    Arc<TransferHandle>,
    Arc<Mutex<Vec<TransferProgress>>>,
) {
    let server = MockFtpServer::start(options).await;
    server.put(REMOTE, served, mtime);
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("data.bin");
    std::fs::write(part_of(&local, "ftp-dl"), partial).expect("seed partial");
    let reg = TransferRegistry::new();
    let handle = relaunch_handle(
        &reg,
        "ftp-dl",
        TransferDirection::Download,
        total,
        persisted_mtime,
    );
    let (sink, events) = recording_sink();

    run_ftp_transfer(
        server.config(),
        FtpDirection::Download,
        REMOTE.to_string(),
        s(&local),
        handle.clone(),
        reg,
        sink,
        partial.len() as u64,
    )
    .await;

    let landed = std::fs::read(&local).expect("read download");
    (server, landed, handle, events)
}

// --- Capability detection (FEAT) ---

#[test]
fn caps_from_features_detect_rest_stream_and_mdtm() {
    let mut features: HashMap<String, Option<String>> = HashMap::new();
    features.insert("SIZE".to_string(), None);
    features.insert("MDTM".to_string(), None);
    features.insert("REST".to_string(), Some("STREAM".to_string()));
    let caps = FtpServerCaps::from_features(&features);
    assert!(caps.rest_stream && caps.mdtm);
    assert!(caps.may_resume() && caps.may_query_mtime());

    // Feature names and values are case-insensitive.
    let mut lower: HashMap<String, Option<String>> = HashMap::new();
    lower.insert("rest".to_string(), Some("stream".to_string()));
    lower.insert("mdtm".to_string(), None);
    let caps = FtpServerCaps::from_features(&lower);
    assert!(caps.rest_stream && caps.mdtm);
}

#[test]
fn caps_without_rest_stream_or_mdtm_refuse_resume_and_mtime() {
    let mut features: HashMap<String, Option<String>> = HashMap::new();
    features.insert("SIZE".to_string(), None);
    // A bare `REST` without the STREAM mode is not the restart we need.
    features.insert("REST".to_string(), None);
    let caps = FtpServerCaps::from_features(&features);
    assert!(!caps.rest_stream && !caps.mdtm);
    assert!(!caps.may_resume(), "FEAT answered without REST STREAM");
    assert!(!caps.may_query_mtime(), "FEAT answered without MDTM");
}

/// A server that does not answer FEAT (a legacy server) advertises nothing,
/// so both are tried and any rejection falls back safely.
#[test]
fn unknown_caps_try_resume_and_mtime() {
    let caps = FtpServerCaps::unknown();
    assert!(caps.may_resume() && caps.may_query_mtime());
}

// --- Download relaunch ---

/// REST and MDTM advertised, source unchanged (same size and mtime): the
/// relaunch resumes from the checkpoint with `REST` and only the tail moves.
#[tokio::test]
async fn download_relaunch_resumes_via_rest_when_rest_and_mdtm_are_supported() {
    let data = content(CHUNK_SIZE * 3 + 17);
    let offset = CHUNK_SIZE + 100;
    let (server, landed, handle, _events) = relaunch_download(
        MockFtpOptions::default(),
        &data,
        MTIME,
        &data[..offset],
        data.len() as u64,
        Some(MTIME_SECS),
    )
    .await;

    assert_eq!(landed, data, "byte-exact after the resume");
    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(
        server.transfers(),
        vec![retr(offset as u64)],
        "resumed from the checkpoint via REST, never from zero"
    );
    assert_eq!(
        handle.source_mtime(),
        Some(MTIME_SECS),
        "MDTM → Unix seconds"
    );
}

/// Same size but a new MDTM: the source was rewritten while the app was
/// closed, so the relaunch restarts from zero instead of splicing versions.
#[tokio::test]
async fn download_relaunch_restarts_when_source_mtime_changed() {
    let data = content(CHUNK_SIZE * 2 + 5);
    let offset = CHUNK_SIZE;
    // The partial holds bytes of the old version.
    let stale = vec![0xAA_u8; offset];
    let (server, landed, handle, _events) = relaunch_download(
        MockFtpOptions::default(),
        &data,
        LATER_MTIME,
        &stale,
        data.len() as u64,
        Some(MTIME_SECS),
    )
    .await;

    assert_eq!(landed, data, "the new version, not a splice");
    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(server.transfers(), vec![retr(0)]);
    assert_eq!(server.rest_commands(), 0);
    assert_eq!(handle.source_mtime(), Some(MTIME_SECS + 300));
}

/// The server does not advertise `REST STREAM`: the relaunch restarts from
/// zero (never even sending `REST`) and says why.
#[tokio::test]
async fn download_relaunch_restarts_from_zero_when_rest_is_unsupported() {
    let data = content(CHUNK_SIZE * 2 + 5);
    let offset = CHUNK_SIZE;
    let (server, landed, handle, events) = relaunch_download(
        MockFtpOptions {
            rest: false,
            ..MockFtpOptions::default()
        },
        &data,
        MTIME,
        &data[..offset],
        data.len() as u64,
        Some(MTIME_SECS),
    )
    .await;

    assert_eq!(landed, data);
    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(server.transfers(), vec![retr(0)]);
    assert_eq!(server.rest_commands(), 0, "REST is not attempted");
    assert!(
        messages(&events)
            .iter()
            .any(|m| m.contains("resume not supported")),
        "the restart is surfaced: {:?}",
        messages(&events)
    );
}

/// No MDTM: only the size can be compared. An unchanged size resumes (an
/// unverified, size-only resume) and no mtime is recorded.
#[tokio::test]
async fn download_relaunch_without_mdtm_falls_back_to_size_only() {
    let data = content(CHUNK_SIZE * 2 + 5);
    let offset = CHUNK_SIZE + 3;
    let no_mdtm = MockFtpOptions {
        mdtm: false,
        ..MockFtpOptions::default()
    };
    let (server, landed, handle, _events) = relaunch_download(
        no_mdtm,
        &data,
        MTIME,
        &data[..offset],
        data.len() as u64,
        Some(MTIME_SECS),
    )
    .await;

    assert_eq!(landed, data);
    assert_eq!(server.transfers(), vec![retr(offset as u64)]);
    assert_eq!(handle.source_mtime(), None, "no mtime to persist");

    // A size change is still caught without an mtime.
    let grown = content(CHUNK_SIZE * 2 + 50);
    let (server, landed, _handle, _events) = relaunch_download(
        no_mdtm,
        &grown,
        MTIME,
        &grown[..offset],
        data.len() as u64,
        None,
    )
    .await;
    assert_eq!(landed, grown);
    assert_eq!(server.transfers(), vec![retr(0)]);
}

/// A legacy server that does not answer FEAT but does honour REST: the resume
/// is attempted and succeeds.
#[tokio::test]
async fn download_relaunch_without_feat_still_tries_rest() {
    let data = content(CHUNK_SIZE * 2 + 5);
    let offset = CHUNK_SIZE;
    let (server, landed, _handle, _events) = relaunch_download(
        MockFtpOptions {
            feat: false,
            ..MockFtpOptions::default()
        },
        &data,
        MTIME,
        &data[..offset],
        data.len() as u64,
        Some(MTIME_SECS),
    )
    .await;

    assert_eq!(landed, data);
    assert_eq!(server.transfers(), vec![retr(offset as u64)]);
}

/// A legacy server that answers neither FEAT nor REST: the rejected REST
/// falls back to a restart from zero rather than failing the transfer.
#[tokio::test]
async fn download_relaunch_restarts_when_rest_is_rejected() {
    let data = content(CHUNK_SIZE * 2 + 5);
    let offset = CHUNK_SIZE;
    let (server, landed, handle, _events) = relaunch_download(
        MockFtpOptions {
            feat: false,
            rest: false,
            mdtm: false,
            ..MockFtpOptions::default()
        },
        &data,
        MTIME,
        &data[..offset],
        data.len() as u64,
        None,
    )
    .await;

    assert_eq!(landed, data);
    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(server.rest_commands(), 1, "REST was tried once");
    assert_eq!(server.transfers(), vec![retr(0)]);
}

/// A fresh transfer records the source mtime on the handle so the first
/// checkpoint persists it.
#[tokio::test]
async fn fresh_download_records_the_source_mtime() {
    let data = content(CHUNK_SIZE + 9);
    let (server, landed, handle, _events) =
        relaunch_download(MockFtpOptions::default(), &data, MTIME, &[], 0, None).await;

    assert_eq!(landed, data);
    assert_eq!(server.transfers(), vec![retr(0)]);
    assert_eq!(handle.source_mtime(), Some(MTIME_SECS));
}

// --- Upload relaunch ---

/// An upload relaunched from its checkpoint: `server` holds `remote_partial`,
/// the local source holds `data`. Returns the handle and events.
async fn relaunch_upload(
    server: &MockFtpServer,
    data: &[u8],
    remote_partial: &[u8],
) -> (Arc<TransferHandle>, Arc<Mutex<Vec<TransferProgress>>>) {
    server.put(REMOTE, remote_partial, MTIME);
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("data.bin");
    std::fs::write(&local, data).expect("seed source");
    let reg = TransferRegistry::new();
    let handle = relaunch_handle(
        &reg,
        "ftp-ul",
        TransferDirection::Upload,
        data.len() as u64,
        local_mtime(&local),
    );
    let (sink, events) = recording_sink();

    run_ftp_transfer(
        server.config(),
        FtpDirection::Upload,
        REMOTE.to_string(),
        s(&local),
        handle.clone(),
        reg,
        sink,
        remote_partial.len() as u64,
    )
    .await;
    (handle, events)
}

#[tokio::test]
async fn upload_relaunch_resumes_via_rest_when_supported() {
    let server = MockFtpServer::start(MockFtpOptions::default()).await;
    let data = content(CHUNK_SIZE * 3 + 1);
    let offset = CHUNK_SIZE * 2;
    let (handle, _events) = relaunch_upload(&server, &data, &data[..offset]).await;

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(server.get(REMOTE).expect("uploaded"), data);
    assert_eq!(server.transfers(), vec![stor(offset as u64)]);
}

#[tokio::test]
async fn upload_relaunch_restarts_from_zero_when_rest_is_unsupported() {
    let server = MockFtpServer::start(MockFtpOptions {
        rest: false,
        ..MockFtpOptions::default()
    })
    .await;
    let data = content(CHUNK_SIZE * 2 + 1);
    let offset = CHUNK_SIZE;
    let (handle, _events) = relaunch_upload(&server, &data, &data[..offset]).await;

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(server.get(REMOTE).expect("uploaded"), data);
    assert_eq!(server.transfers(), vec![stor(0)]);
    assert_eq!(server.rest_commands(), 0);
}

// --- Relaunch after a crash: partial past the checkpoint (#5611) ---

/// The crash kept writing after the last persisted checkpoint, so the local
/// partial runs past it. It is trimmed back and the download resumes from the
/// checkpoint via `REST`, instead of restarting from zero.
#[tokio::test]
async fn download_relaunch_trims_a_partial_past_the_checkpoint_and_resumes() {
    let data = content(CHUNK_SIZE * 3 + 17);
    let checkpoint = CHUNK_SIZE + 100;
    let server = MockFtpServer::start(MockFtpOptions::default()).await;
    server.put(REMOTE, &data, MTIME);
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("data.bin");
    std::fs::write(part_of(&local, "ftp-dl-past"), &data[..CHUNK_SIZE * 2 + 3])
        .expect("seed partial");
    let reg = TransferRegistry::new();
    let handle = relaunch_handle(
        &reg,
        "ftp-dl-past",
        TransferDirection::Download,
        data.len() as u64,
        Some(MTIME_SECS),
    );
    let (sink, _events) = recording_sink();

    run_ftp_transfer(
        server.config(),
        FtpDirection::Download,
        REMOTE.to_string(),
        s(&local),
        handle.clone(),
        reg,
        sink,
        checkpoint as u64,
    )
    .await;

    assert_eq!(std::fs::read(&local).expect("read"), data, "byte-exact");
    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(
        server.transfers(),
        vec![retr(checkpoint as u64)],
        "resumed from the checkpoint, never from zero"
    );
}

/// An upload's remote partial past the checkpoint cannot be trimmed over FTP
/// (and `REST` + `STOR` past it is up to the server), so the relaunch
/// restarts from zero with a plain `STOR` — and the row says why.
#[tokio::test]
async fn upload_relaunch_past_the_checkpoint_restarts_with_a_reason() {
    let server = MockFtpServer::start(MockFtpOptions::default()).await;
    let data = content(CHUNK_SIZE * 3 + 1);
    let checkpoint = CHUNK_SIZE;
    server.put(REMOTE, &data[..CHUNK_SIZE * 2], MTIME);
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("data.bin");
    std::fs::write(&local, &data).expect("seed source");
    let reg = TransferRegistry::new();
    let handle = relaunch_handle(
        &reg,
        "ftp-ul-past",
        TransferDirection::Upload,
        data.len() as u64,
        local_mtime(&local),
    );
    let (sink, events) = recording_sink();

    run_ftp_transfer(
        server.config(),
        FtpDirection::Upload,
        REMOTE.to_string(),
        s(&local),
        handle.clone(),
        reg,
        sink,
        checkpoint as u64,
    )
    .await;

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(server.get(REMOTE).expect("uploaded"), data, "byte-exact");
    assert_eq!(server.transfers(), vec![stor(0)]);
    assert_eq!(
        server.rest_commands(),
        0,
        "never resumed past the checkpoint"
    );
    assert!(
        messages(&events)
            .iter()
            .any(|m| m == super::super::attempt::UNTRIMMABLE_PARTIAL_NOTE),
        "the restart is surfaced: {:?}",
        messages(&events)
    );
}

// --- A folder path handed to a download (#3944) ---

/// A download of a folder path fails: `RETR` on a directory is refused (a real
/// server answers `550`, like the mock for a path that is not a file), so the
/// transfer ends `Failed` after its retries and never lands any content: the
/// executor only ever created its own partial (#7299). `session_download` still
/// refuses a folder up front and the frontend copies folders file by file
/// (#3944).
#[tokio::test]
async fn download_of_a_folder_path_fails_and_lands_no_content() {
    let server = MockFtpServer::start(MockFtpOptions::default()).await;
    server.put("/pub/inner.bin", &content(64), MTIME);
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("pub");
    let reg = TransferRegistry::new();
    let handle = reg.enqueue(
        "ftp-dir",
        "ftp-session",
        TransferDirection::Download,
        "pub",
        "/pub",
        0,
    );
    let (sink, _events) = recording_sink();

    // A permanently failed transfer waits for a manual retry or cancel, so run
    // it in the background and cancel it once it has failed.
    let run = tokio::spawn(run_ftp_transfer(
        server.config(),
        FtpDirection::Download,
        "/pub".to_string(),
        s(&local),
        handle.clone(),
        reg.clone(),
        sink,
        0,
    ));
    tokio::time::timeout(std::time::Duration::from_secs(30), async {
        while handle.state().tag() != TransferStateTag::Failed {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the folder download fails");

    assert!(server.transfers().is_empty(), "no RETR ever streamed data");
    let landed = std::fs::read(&local).unwrap_or_default();
    assert!(landed.is_empty(), "a folder download must not land content");

    reg.cancel("ftp-dir");
    run.await.expect("executor task");
}

/// A download that fails for good leaves the file it would have replaced
/// exactly as it was (#7299): nothing is written under the real name before
/// the transfer has completed.
#[tokio::test]
async fn a_failed_download_keeps_the_file_it_would_replace() {
    const ORIGINAL: &[u8] = b"the good copy the user already had";
    let server = MockFtpServer::start(MockFtpOptions::default()).await;
    server.put("/pub/inner.bin", &content(64), MTIME);
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("data.bin");
    std::fs::write(&local, ORIGINAL).expect("seed original");
    let reg = TransferRegistry::new();
    let handle = reg.enqueue(
        "ftp-keep",
        "ftp-session",
        TransferDirection::Download,
        "data.bin",
        "/pub",
        0,
    );
    let (sink, _events) = recording_sink();

    // `RETR` on a folder is refused, so every attempt fails after the local
    // destination has been opened.
    let run = tokio::spawn(run_ftp_transfer(
        server.config(),
        FtpDirection::Download,
        "/pub".to_string(),
        s(&local),
        handle.clone(),
        reg.clone(),
        sink,
        0,
    ));
    tokio::time::timeout(std::time::Duration::from_secs(30), async {
        while !matches!(
            handle.state(),
            TransferState::Failed {
                retryable: false,
                ..
            }
        ) {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the download fails for good");
    assert!(
        std::fs::read(&local).expect("read original") == ORIGINAL,
        "a failed download must not truncate the file it would replace"
    );

    reg.cancel("ftp-keep");
    run.await.expect("executor task");
    assert!(std::fs::read(&local).expect("read original") == ORIGINAL);
    let left: Vec<_> = std::fs::read_dir(dir.path())
        .expect("list")
        .map(|e| e.expect("entry").file_name())
        .collect();
    assert_eq!(
        left.len(),
        1,
        "no temp file left after the cancel: {left:?}"
    );
}

// --- Cancel while the probe is parked (#4672) ---

/// A server that accepts the control connection and never sends its greeting
/// parks the up-front probe; a cancel must still settle promptly and once.
#[tokio::test]
async fn cancel_during_a_parked_probe_settles_promptly() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let (accepted_tx, mut accepted) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        let mut held = Vec::new();
        while let Ok((stream, _)) = listener.accept().await {
            held.push(stream);
            let _ = accepted_tx.send(());
        }
    });
    let config = FtpConfig {
        host: "127.0.0.1".to_string(),
        port,
        connect_timeout_secs: 120,
        ..FtpConfig::default()
    };
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("data.bin");
    let reg = TransferRegistry::new();
    let handle = reg.enqueue(
        "ftp-parked",
        "ftp-session",
        TransferDirection::Download,
        "data.bin",
        REMOTE,
        0,
    );
    let (sink, events) = recording_sink();
    let task = tokio::spawn(run_ftp_transfer(
        config,
        FtpDirection::Download,
        REMOTE.to_string(),
        s(&local),
        handle.clone(),
        reg.clone(),
        sink,
        0,
    ));
    tokio::time::timeout(std::time::Duration::from_secs(10), accepted.recv())
        .await
        .expect("the probe connects")
        .expect("server alive");

    assert!(reg.cancel("ftp-parked"));
    tokio::time::timeout(std::time::Duration::from_secs(5), task)
        .await
        .expect("a cancel during a parked probe settles promptly")
        .expect("task");

    assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
    let events = events.lock().expect("lock");
    let cancelled = events
        .iter()
        .filter(|p| p.phase == TransferPhase::Cancelled)
        .count();
    assert_eq!(cancelled, 1, "exactly one terminal emit");
    assert_eq!(
        events.last().map(|p| p.phase),
        Some(TransferPhase::Cancelled)
    );
    assert!(reg.get("ftp-parked").is_none(), "registry entry dropped");
}

// --- A busy passive range (#6232) ---

/// Download `REMOTE` fresh from `server` and return how it settled, the
/// landed bytes and the recorded progress messages. A failed attempt with
/// retries left is `Failed { retryable: true }` during its backoff, so only
/// `Completed` or a spent retry budget counts as settled. A permanent failure
/// waits for a manual retry, so the run is cancelled once it has settled.
async fn download_until_settled(
    server: &MockFtpServer,
) -> (TransferStateTag, Vec<u8>, Vec<String>) {
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("data.bin");
    let reg = TransferRegistry::new();
    let handle = reg.enqueue(
        "ftp-busy",
        "ftp-session",
        TransferDirection::Download,
        "data.bin",
        REMOTE,
        0,
    );
    let (sink, events) = recording_sink();
    let run = tokio::spawn(run_ftp_transfer(
        server.config(),
        FtpDirection::Download,
        REMOTE.to_string(),
        s(&local),
        handle.clone(),
        reg.clone(),
        sink,
        0,
    ));
    let settled = tokio::time::timeout(std::time::Duration::from_secs(30), async {
        loop {
            let state = handle.state();
            let settled = matches!(
                state,
                TransferState::Completed
                    | TransferState::Failed {
                        retryable: false,
                        ..
                    }
            );
            if settled {
                return state.tag();
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the download completes or fails within its retry budget");
    reg.cancel("ftp-busy");
    tokio::time::timeout(std::time::Duration::from_secs(5), run)
        .await
        .expect("the executor ends")
        .expect("executor task");
    let landed = std::fs::read(&local).unwrap_or_default();
    (settled, landed, messages(&events))
}

/// A server whose passive range is briefly full answers the data-connection
/// request with `425`. That is transient: the queue retries the attempt (after
/// its 1 s backoff) and the download completes.
#[tokio::test]
async fn a_busy_passive_range_is_retried_and_the_download_completes() {
    let server = MockFtpServer::start(MockFtpOptions::default()).await;
    let data = content(4096);
    server.put(REMOTE, &data, MTIME);
    server.refuse_passive(1);

    let (tag, landed, messages) = download_until_settled(&server).await;

    assert_eq!(tag, TransferStateTag::Completed);
    assert_eq!(landed, data, "the retried attempt lands every byte");
    assert!(
        messages.iter().any(|m| m.contains("425")),
        "the failed attempt is reported with the server's 425: {messages:?}"
    );
}

/// A passive range that stays full is not retried forever: after the retry
/// budget the transfer fails, and the last message names the server's `425`.
#[tokio::test]
async fn a_passive_range_that_stays_busy_fails_and_names_the_425() {
    let server = MockFtpServer::start(MockFtpOptions::default()).await;
    server.put(REMOTE, &content(4096), MTIME);
    server.refuse_passive(usize::MAX);

    let (tag, _landed, messages) = download_until_settled(&server).await;

    assert_eq!(tag, TransferStateTag::Failed);
    let last = messages.last().cloned().unwrap_or_default();
    assert!(
        last.contains("425") && last.contains("Address already in use"),
        "the give-up message carries the server's reason: {last:?}"
    );
    assert!(server.transfers().is_empty(), "no data was ever streamed");
}

// ── Replace, then cancel: the original survives (#7299) ─────────────────────

/// An upload of `data` over [`REMOTE`] (which holds `b"the original"`) on its
/// own task, with the server holding every `STOR` after its first bytes.
async fn held_upload(
    options: MockFtpOptions,
    data: &[u8],
) -> (
    MockFtpServer,
    TransferRegistry,
    Arc<TransferHandle>,
    tokio::task::JoinHandle<()>,
    tempfile::TempDir,
) {
    let server = MockFtpServer::start(options).await;
    server.put(REMOTE, b"the original", MTIME);
    server.hold_stor(true);
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("data.bin");
    std::fs::write(&local, data).expect("write");
    let reg = TransferRegistry::new();
    let handle = reg.enqueue(
        "rc7299",
        "ftp-session",
        TransferDirection::Upload,
        "data.bin",
        REMOTE,
        data.len() as u64,
    );
    let (sink, _events) = recording_sink();
    let task = tokio::spawn(run_ftp_transfer(
        server.config(),
        FtpDirection::Upload,
        REMOTE.to_string(),
        s(&local),
        handle.clone(),
        reg.clone(),
        sink,
        0,
    ));
    (server, reg, handle, task, dir)
}

/// Wait until `check` holds, failing after 10 s.
async fn until(what: &str, check: impl Fn() -> bool) {
    let waited = async {
        while !check() {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
    };
    tokio::time::timeout(std::time::Duration::from_secs(10), waited)
        .await
        .unwrap_or_else(|_| panic!("timed out waiting for {what}"));
}

/// Cancel a held upload once bytes arrived, then release the server.
async fn cancel_held(
    server: &MockFtpServer,
    reg: &TransferRegistry,
    handle: &Arc<TransferHandle>,
    task: tokio::task::JoinHandle<()>,
) {
    until("upload bytes", || server.received() > 0).await;
    assert!(reg.cancel("rc7299"));
    // Long enough for the executor to see the cancel before the data flows.
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    server.hold_stor(false);
    tokio::time::timeout(std::time::Duration::from_secs(30), task)
        .await
        .expect("the upload settles")
        .expect("task");
    assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
}

#[tokio::test]
async fn replace_then_cancel_keeps_the_original_on_a_renaming_server() {
    let options = MockFtpOptions {
        rename_overwrites: true,
        ..MockFtpOptions::default()
    };
    let (server, reg, handle, task, _dir) = held_upload(options, &content(4_000_000)).await;
    until("the upload is planned", || server.received() > 0).await;
    assert!(!handle.snapshot().in_place);
    cancel_held(&server, &reg, &handle, task).await;

    assert_eq!(server.get(REMOTE).as_deref(), Some(&b"the original"[..]));
    until("the partial is removed", || {
        !server.paths().iter().any(|p| p.ends_with(".termihub-part"))
    })
    .await;
}

#[tokio::test]
async fn a_completed_upload_on_a_renaming_server_is_moved_into_place() {
    let server = MockFtpServer::start(MockFtpOptions {
        rename_overwrites: true,
        ..MockFtpOptions::default()
    })
    .await;
    server.put(REMOTE, b"the original", MTIME);
    let data = content(CHUNK_SIZE * 2 + 5);
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("data.bin");
    std::fs::write(&local, &data).expect("write");
    let reg = TransferRegistry::new();
    let handle = reg.enqueue(
        "up7299",
        "ftp-session",
        TransferDirection::Upload,
        "data.bin",
        REMOTE,
        data.len() as u64,
    );
    let (sink, events) = recording_sink();
    run_ftp_transfer(
        server.config(),
        FtpDirection::Upload,
        REMOTE.to_string(),
        s(&local),
        handle.clone(),
        reg,
        sink,
        0,
    )
    .await;

    assert_eq!(
        handle.state().tag(),
        TransferStateTag::Completed,
        "{:?}",
        messages(&events)
    );
    assert!(server.get(REMOTE).expect("uploaded") == data);
    assert_eq!(
        server.renames(),
        vec![(
            "/pub/.data.bin.up7299.termihub-part".to_string(),
            REMOTE.to_string()
        )]
    );
    assert!(!server.paths().iter().any(|p| p.contains(".termihub-")));
}

/// A server that refuses to rename over a file gets the in-place write; the
/// row says so, and a cancel does not delete the file that was there.
#[tokio::test]
async fn without_overwrite_on_rename_the_upload_writes_in_place() {
    let (server, reg, handle, task, _dir) =
        held_upload(MockFtpOptions::default(), &content(4_000_000)).await;
    until("upload bytes", || server.received() > 0).await;
    assert!(handle.snapshot().in_place);
    cancel_held(&server, &reg, &handle, task).await;

    assert!(
        server.get(REMOTE).is_some(),
        "the user's file is not deleted"
    );
    assert!(server.renames().is_empty());
    assert!(!server.paths().iter().any(|p| p.contains(".termihub-")));
}

// --- Free space (#9200) ---

/// A download larger than this computer's free space fails at once with the
/// typed `disk_full` on the local side, before a byte is fetched or written.
#[tokio::test]
async fn a_download_that_cannot_fit_locally_fails_at_once_with_disk_full() {
    let server = MockFtpServer::start(MockFtpOptions::default()).await;
    server.put_claiming_size(REMOTE, &content(1024), 1 << 60);
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("data.bin");
    let reg = TransferRegistry::new();
    let handle = reg.enqueue(
        "ftp-full",
        "ftp-session",
        TransferDirection::Download,
        "data.bin",
        REMOTE,
        0,
    );
    let events = Arc::new(Mutex::new(Vec::new()));
    let rec = events.clone();
    let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
        rec.lock()
            .expect("lock")
            .push((p.phase, p.code, p.side, p.attempt));
    });

    let task = tokio::spawn(run_ftp_transfer(
        server.config(),
        FtpDirection::Download,
        REMOTE.to_string(),
        s(&local),
        handle.clone(),
        reg.clone(),
        sink,
        0,
    ));
    // A failed transfer waits for a manual retry; cancel ends it.
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        while handle.state().tag() != TransferStateTag::Failed {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("the download fails at once");
    assert!(reg.cancel("ftp-full"));
    task.await.expect("join");

    let events = events.lock().expect("lock").clone();
    let failures: Vec<_> = events.iter().filter(|e| e.1.is_some()).collect();
    assert_eq!(
        failures,
        [&(
            TransferPhase::Error,
            Some("disk_full"),
            Some(TransferSide::Local),
            1
        )],
        "{events:?}"
    );
    assert!(
        !server.transfers().iter().any(|t| t.command == "RETR"),
        "nothing was fetched: {:?}",
        server.transfers()
    );
    assert!(
        !part_of(&local, "ftp-full").exists(),
        "no partial was written"
    );
    assert!(!local.exists());
}

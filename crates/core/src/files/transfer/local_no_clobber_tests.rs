//! A queued local copy the user did not confirm as a Replace never replaces a
//! file (#7743): a copy onto a destination that exists — also one spelled in
//! another case in a folder that does not tell names apart by case — fails at
//! once, without retries, with an "already exists" refusal and leaves the
//! file as it was. A confirmed Replace overwrites.

use std::sync::Mutex;

use super::*;
use crate::files::transfer::{TransferDirection, TransferProgress, TransferStateTag};

const KEPT: &[u8] = b"the file the user already had";

/// A sink recording every emitted `(phase, message)`.
type Events = Arc<Mutex<Vec<(TransferPhase, Option<String>)>>>;

fn event_sink() -> (ProgressSink, Events) {
    let events: Events = Arc::new(Mutex::new(Vec::new()));
    let rec = events.clone();
    let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
        rec.lock().expect("lock").push((p.phase, p.message.clone()));
    });
    (sink, events)
}

/// The messages of every `Error` phase emitted so far.
fn errors(events: &Events) -> Vec<String> {
    events
        .lock()
        .expect("lock")
        .iter()
        .filter(|(phase, _)| *phase == TransferPhase::Error)
        .map(|(_, message)| message.clone().unwrap_or_default())
        .collect()
}

fn content(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i % 251) as u8).collect()
}

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

fn enqueue(reg: &TransferRegistry, id: &str, dest: &str) -> Arc<TransferHandle> {
    reg.enqueue(
        id,
        LOCAL_TRANSFER_SESSION,
        TransferDirection::Download,
        "f",
        dest,
        0,
    )
}

/// Poll `cond` (yielding to the executor) until it holds, bounded.
async fn wait_for(cond: impl Fn() -> bool) {
    for _ in 0..20_000 {
        if cond() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(1)).await;
    }
    panic!("condition not reached");
}

/// Whether `dir` treats `CaseProbe` and `caseprobe` as one name.
fn folds_case(dir: &Path) -> bool {
    std::fs::write(dir.join("CaseProbe"), b"").expect("probe");
    let folds = dir.join("caseprobe").exists();
    std::fs::remove_file(dir.join("CaseProbe")).expect("probe");
    folds
}

/// Copy `src` → `dest` with no-clobber set as `no_clobber`; returns the
/// registry, the handle, the events and the running task.
fn spawn(
    src: &Path,
    dest: &Path,
    id: &str,
    no_clobber: bool,
) -> (
    TransferRegistry,
    Arc<TransferHandle>,
    Events,
    tokio::task::JoinHandle<()>,
) {
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, id, &s(dest));
    handle.set_no_clobber(no_clobber);
    let (sink, events) = event_sink();
    let task = tokio::spawn(run_local_transfer(
        s(src),
        s(dest),
        handle.clone(),
        reg.clone(),
        sink,
        0,
    ));
    (reg, handle, events, task)
}

/// The copy is refused at its first attempt with an "already exists" error,
/// not retried; cancelling the failed row ends it.
async fn refused_once(
    reg: &TransferRegistry,
    handle: &Arc<TransferHandle>,
    events: &Events,
    task: tokio::task::JoinHandle<()>,
) {
    wait_for(|| errors(events).len() == 1).await;
    assert_eq!(handle.state().tag(), TransferStateTag::Failed);
    assert_eq!(handle.snapshot().attempt, 1, "a refusal is not retried");
    let refusal = errors(events).remove(0);
    assert!(refusal.contains("already exists"), "{refusal}");
    assert!(reg.cancel(&handle.transfer_id));
    task.await.expect("join");
}

#[tokio::test]
async fn a_queued_copy_onto_an_existing_file_refuses_and_keeps_it() {
    let dir = tempfile::tempdir().expect("tempdir");
    let src = dir.path().join("src.bin");
    std::fs::write(&src, content(CHUNK_SIZE * 2 + 5)).expect("write");
    let dest = dir.path().join("dst.bin");
    std::fs::write(&dest, KEPT).expect("seed");

    let (reg, handle, events, task) = spawn(&src, &dest, "nc-local-1", true);
    refused_once(&reg, &handle, &events, task).await;

    assert_eq!(std::fs::read(&dest).expect("read"), KEPT);
    assert!(
        !partial_path(&s(&dest), "nc-local-1").exists(),
        "the partial is removed"
    );
}

#[tokio::test]
async fn a_queued_copy_onto_a_case_variant_refuses_and_keeps_it() {
    let dir = tempfile::tempdir().expect("tempdir");
    if !folds_case(dir.path()) {
        return; // Readme.bin and README.bin are two files here.
    }
    let src = dir.path().join("src.bin");
    std::fs::write(&src, content(CHUNK_SIZE + 3)).expect("write");
    let existing = dir.path().join("README.bin");
    std::fs::write(&existing, KEPT).expect("seed");
    let dest = dir.path().join("Readme.bin");

    let (reg, handle, events, task) = spawn(&src, &dest, "nc-local-case", true);
    refused_once(&reg, &handle, &events, task).await;

    assert_eq!(std::fs::read(&existing).expect("read"), KEPT);
}

#[tokio::test]
async fn a_no_clobber_queued_copy_to_a_free_name_completes() {
    let dir = tempfile::tempdir().expect("tempdir");
    let data = content(CHUNK_SIZE * 2 + 5);
    let src = dir.path().join("src.bin");
    std::fs::write(&src, &data).expect("write");
    let dest = dir.path().join("fresh.bin");

    let (_reg, handle, _events, task) = spawn(&src, &dest, "nc-local-free", true);
    task.await.expect("join");

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(std::fs::read(&dest).expect("read"), data);
}

#[tokio::test]
async fn a_confirmed_replace_queued_copy_overwrites() {
    let dir = tempfile::tempdir().expect("tempdir");
    let data = content(CHUNK_SIZE * 2 + 5);
    let src = dir.path().join("src.bin");
    std::fs::write(&src, &data).expect("write");
    let dest = dir.path().join("dst.bin");
    std::fs::write(&dest, KEPT).expect("seed");

    let (_reg, handle, _events, task) = spawn(&src, &dest, "nc-local-replace", false);
    task.await.expect("join");

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(std::fs::read(&dest).expect("read"), data);
}

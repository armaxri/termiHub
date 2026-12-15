//! A transfer the user did not confirm as a Replace never replaces a file
//! (#7734): an upload or a download onto a destination that exists fails at
//! once — no retries — with an "already exists" refusal, and leaves the file
//! as it was. A Retry from the queue keeps that decision; a confirmed Replace
//! overwrites.

use super::*;

const KEPT: &[u8] = b"the file the user already had";

/// A sink recording every emitted `(phase, message)`.
type Events = Arc<Mutex<Vec<(TransferPhase, Option<String>)>>>;

fn event_sink() -> (ProgressSink, Events) {
    let events: Events = Arc::new(Mutex::new(Vec::new()));
    let rec = events.clone();
    let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
        rec.lock().unwrap().push((p.phase, p.message.clone()));
    });
    (sink, events)
}

/// The messages of every `Error` phase emitted so far.
fn errors(events: &Events) -> Vec<String> {
    events
        .lock()
        .unwrap()
        .iter()
        .filter(|(phase, _)| *phase == TransferPhase::Error)
        .map(|(_, message)| message.clone().unwrap_or_default())
        .collect()
}

fn target_with(plan: Option<ReplacePlan>, data: Option<&[u8]>) -> Arc<MemTarget> {
    let target = MemTarget::default();
    *target.replace_plan.lock().unwrap() = plan.map(PlanAnswer::Plan);
    if let Some(data) = data {
        target
            .files
            .lock()
            .unwrap()
            .insert(REMOTE.into(), data.to_vec());
    }
    Arc::new(target)
}

/// Spawn `direction` with no-clobber set as `no_clobber`.
fn spawn(
    target: &Arc<MemTarget>,
    direction: TransferDirection,
    local: &Path,
    id: &str,
    no_clobber: bool,
) -> (
    TransferRegistry,
    Arc<TransferHandle>,
    Events,
    tokio::task::JoinHandle<()>,
) {
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, id, direction);
    handle.set_no_clobber(no_clobber);
    let (sink, events) = event_sink();
    let task = tokio::spawn(run(target, direction, local, &handle, &reg, sink));
    (reg, handle, events, task)
}

/// Refused once, retried from the queue, refused again, then cancelled: the
/// refusal is permanent at the first attempt, says the file already exists,
/// and the retry keeps the decision.
async fn refuses_and_retry_keeps_it(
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

    assert!(
        reg.retry(&handle.transfer_id),
        "the failed row is retryable"
    );
    wait_for(|| errors(events).len() == 2).await;
    assert_eq!(handle.state().tag(), TransferStateTag::Failed);

    assert!(reg.cancel(&handle.transfer_id));
    task.await.unwrap();
}

#[tokio::test]
async fn a_staged_upload_onto_an_existing_file_refuses_and_keeps_it() {
    let target = target_with(Some(ReplacePlan::Staged), Some(KEPT));
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("in.bin");
    std::fs::write(&local, content(CHUNK_SIZE + 3)).unwrap();

    let (reg, handle, events, task) =
        spawn(&target, TransferDirection::Upload, &local, "nc-up", true);
    refuses_and_retry_keeps_it(&reg, &handle, &events, task).await;

    assert_eq!(target.file().as_deref(), Some(KEPT));
    assert!(target.replaces.lock().unwrap().is_empty(), "nothing moved");
}

#[tokio::test]
async fn an_in_place_upload_onto_an_existing_file_writes_nothing() {
    let target = target_with(Some(ReplacePlan::InPlace { existed: true }), Some(KEPT));
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("in.bin");
    std::fs::write(&local, content(CHUNK_SIZE + 3)).unwrap();

    let (reg, handle, events, task) = spawn(
        &target,
        TransferDirection::Upload,
        &local,
        "nc-inplace",
        true,
    );
    refuses_and_retry_keeps_it(&reg, &handle, &events, task).await;

    assert_eq!(target.file().as_deref(), Some(KEPT));
    assert!(target.writes.lock().unwrap().is_empty(), "no byte written");
}

#[tokio::test]
async fn a_no_clobber_upload_to_a_free_name_completes() {
    let target = target_with(Some(ReplacePlan::Staged), None);
    let data = content(CHUNK_SIZE + 3);
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("in.bin");
    std::fs::write(&local, &data).unwrap();

    let (_reg, handle, _events, task) =
        spawn(&target, TransferDirection::Upload, &local, "nc-free", true);
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(target.file(), Some(data));
}

#[tokio::test]
async fn a_confirmed_replace_upload_overwrites() {
    let target = target_with(Some(ReplacePlan::Staged), Some(KEPT));
    let data = content(CHUNK_SIZE + 3);
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("in.bin");
    std::fs::write(&local, &data).unwrap();

    let (_reg, handle, _events, task) = spawn(
        &target,
        TransferDirection::Upload,
        &local,
        "nc-replace",
        false,
    );
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(target.file(), Some(data));
}

#[tokio::test]
async fn a_download_onto_an_existing_file_refuses_and_keeps_it() {
    let target = MemTarget::with_file(content(CHUNK_SIZE + 3));
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("out.bin");
    std::fs::write(&local, KEPT).unwrap();

    let (reg, handle, events, task) = spawn(
        &target,
        TransferDirection::Download,
        &local,
        "nc-down",
        true,
    );
    refuses_and_retry_keeps_it(&reg, &handle, &events, task).await;

    assert_eq!(std::fs::read(&local).unwrap(), KEPT);
    assert_eq!(names_in(dir.path()), ["out.bin"], "the partial is removed");
}

#[tokio::test]
async fn a_download_onto_a_file_that_appeared_meanwhile_keeps_it() {
    // The destination is free when the download starts and taken by the
    // time it completes: the final move still refuses it.
    let target = MemTarget::with_file(content(CHUNK_SIZE * 2));
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("out.bin");
    let racer = local.clone();
    *target.on_read.lock().unwrap() = Some(Box::new(move |call| {
        if call == 1 {
            std::fs::write(&racer, KEPT).unwrap();
        }
    }));

    let (reg, handle, events, task) = spawn(
        &target,
        TransferDirection::Download,
        &local,
        "nc-race",
        true,
    );
    wait_for(|| errors(&events).len() == 1).await;
    assert!(reg.cancel(&handle.transfer_id));
    task.await.unwrap();

    assert_eq!(std::fs::read(&local).unwrap(), KEPT);
}

#[tokio::test]
async fn a_confirmed_replace_download_overwrites() {
    let data = content(CHUNK_SIZE + 3);
    let target = MemTarget::with_file(data.clone());
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("out.bin");
    std::fs::write(&local, KEPT).unwrap();

    let (_reg, handle, _events, task) = spawn(
        &target,
        TransferDirection::Download,
        &local,
        "nc-dl-replace",
        false,
    );
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(std::fs::read(&local).unwrap(), data);
}

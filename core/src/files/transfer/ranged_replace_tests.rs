//! An upload through an agent that can rename over a file is staged (#7361):
//! it writes `.<name>.<id>.termihub-part` and moves it over the destination
//! only once every byte has arrived, so a cancel or a failure never truncates
//! or deletes the file that was there. An agent that cannot — or a
//! destination that must not be replaced by a rename — keeps the in-place
//! write.

use super::*;

const ORIGINAL: &[u8] = b"the original";

/// The partial the upload `id` to [`REMOTE`] writes.
fn remote_part(id: &str) -> String {
    crate::files::partial::remote_partial_path(REMOTE, id)
}

/// A target that answers every `plan_replace` with `answer`.
fn target_planning(answer: PlanAnswer, original: Option<&[u8]>) -> Arc<MemTarget> {
    let target = MemTarget::default();
    *target.replace_plan.lock().unwrap() = Some(answer);
    if let Some(data) = original {
        target
            .files
            .lock()
            .unwrap()
            .insert(REMOTE.into(), data.to_vec());
    }
    Arc::new(target)
}

fn staging_target(original: Option<&[u8]>) -> Arc<MemTarget> {
    target_planning(PlanAnswer::Plan(ReplacePlan::Staged), original)
}

fn remote_file(target: &MemTarget, path: &str) -> Option<Vec<u8>> {
    target.files.lock().unwrap().get(path).cloned()
}

fn local_source(dir: &tempfile::TempDir, data: &[u8]) -> std::path::PathBuf {
    let local = dir.path().join("in.bin");
    std::fs::write(&local, data).unwrap();
    local
}

fn spawn_upload(
    target: &Arc<MemTarget>,
    local: &Path,
    handle: &Arc<TransferHandle>,
    reg: &TransferRegistry,
) -> tokio::task::JoinHandle<()> {
    let (sink, _) = recording_sink();
    tokio::spawn(run(
        target,
        TransferDirection::Upload,
        local,
        handle,
        reg,
        sink,
    ))
}

#[tokio::test]
async fn a_staged_upload_writes_the_partial_and_moves_it_into_place() {
    let data = content(CHUNK_SIZE * 2 + 5);
    let target = staging_target(Some(ORIGINAL));
    let dir = tempfile::tempdir().unwrap();
    let local = local_source(&dir, &data);
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "staged-ul", TransferDirection::Upload);

    spawn_upload(&target, &local, &handle, &reg).await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert!(
        !handle.snapshot().in_place,
        "a staged upload is not in place"
    );
    let part = remote_part("staged-ul");
    assert_eq!(
        *target.plans.lock().unwrap(),
        vec![(REMOTE.to_string(), part.clone())]
    );
    assert_eq!(
        *target.replaces.lock().unwrap(),
        vec![(part.clone(), REMOTE.to_string())]
    );
    assert_eq!(target.file().unwrap(), data);
    assert!(remote_file(&target, &part).is_none(), "partial moved away");
}

/// Replace, then Cancel, mid-upload: the destination still holds every byte
/// it held before, and only the partial is removed.
#[tokio::test]
async fn cancelling_a_staged_upload_keeps_the_original_untouched() {
    let target = staging_target(Some(ORIGINAL));
    // The first chunk lands; the second never returns.
    target.park_write_from.store(2, Ordering::SeqCst);
    let dir = tempfile::tempdir().unwrap();
    let local = local_source(&dir, &content(CHUNK_SIZE * 3));
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "cancel-staged", TransferDirection::Upload);
    let part = remote_part("cancel-staged");

    let task = spawn_upload(&target, &local, &handle, &reg);
    wait_for(|| target.writes.lock().unwrap().len() >= 2).await;
    assert_eq!(
        target.file().as_deref(),
        Some(ORIGINAL),
        "untouched mid-upload"
    );
    assert_eq!(
        remote_file(&target, &part).map(|p| p.len()),
        Some(CHUNK_SIZE)
    );
    assert!(reg.cancel("cancel-staged"));
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
    assert_eq!(target.file().as_deref(), Some(ORIGINAL));
    assert!(remote_file(&target, &part).is_none(), "partial removed");
    assert!(target.replaces.lock().unwrap().is_empty());
}

/// A cancel while the agent is still planning: the agent may have created
/// the partial already, so the cleanup removes it, and nothing else.
#[tokio::test]
async fn cancelling_during_the_plan_removes_a_partial_the_agent_created() {
    let target = target_planning(PlanAnswer::CreatesThenParks, Some(ORIGINAL));
    let dir = tempfile::tempdir().unwrap();
    let local = local_source(&dir, &content(CHUNK_SIZE));
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "cancel-plan", TransferDirection::Upload);
    let part = remote_part("cancel-plan");

    let task = spawn_upload(&target, &local, &handle, &reg);
    wait_for(|| remote_file(&target, &part).is_some()).await;
    assert!(reg.cancel("cancel-plan"));
    tokio::time::timeout(std::time::Duration::from_secs(5), task)
        .await
        .expect("a cancel during the plan settles promptly")
        .unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
    assert_eq!(target.file().as_deref(), Some(ORIGINAL));
    assert!(remote_file(&target, &part).is_none(), "partial removed");
    assert!(target.writes.lock().unwrap().is_empty(), "nothing written");
}

/// A cancelled upload to a new name leaves nothing behind: neither the
/// partial nor a file under the real name.
#[tokio::test]
async fn cancelling_a_staged_upload_to_a_new_name_leaves_nothing() {
    let target = staging_target(None);
    target.park_write_from.store(2, Ordering::SeqCst);
    let dir = tempfile::tempdir().unwrap();
    let local = local_source(&dir, &content(CHUNK_SIZE * 3));
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "cancel-new", TransferDirection::Upload);

    let task = spawn_upload(&target, &local, &handle, &reg);
    wait_for(|| target.writes.lock().unwrap().len() >= 2).await;
    assert!(target.file().is_none(), "nothing under the real name yet");
    assert!(reg.cancel("cancel-new"));
    task.await.unwrap();

    assert!(target.files.lock().unwrap().is_empty());
}

/// A failed chunk retries on the partial; the destination changes only when
/// the upload completes.
#[tokio::test]
async fn a_failed_chunk_of_a_staged_upload_retries_on_the_partial() {
    let data = content(CHUNK_SIZE * 3 + 9);
    let target = staging_target(Some(ORIGINAL));
    target.fail_write_call.store(2, Ordering::SeqCst);
    let dir = tempfile::tempdir().unwrap();
    let local = local_source(&dir, &data);
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "retry-staged", TransferDirection::Upload);

    spawn_upload(&target, &local, &handle, &reg).await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(target.file().unwrap(), data);
    let step = CHUNK_SIZE as u64;
    assert_eq!(
        *target.writes.lock().unwrap(),
        vec![0, step, step, 2 * step, 3 * step]
    );
    assert_eq!(target.replaces.lock().unwrap().len(), 1);
}

/// A relaunched upload finds its own partial again (it is named after the
/// transfer id) and resumes from the bytes it holds.
#[tokio::test]
async fn a_relaunched_staged_upload_resumes_from_its_partial() {
    let data = content(CHUNK_SIZE * 3 + 9);
    let checkpoint = CHUNK_SIZE as u64;
    let target = staging_target(Some(ORIGINAL));
    let part = remote_part("ul-relaunch");
    target
        .files
        .lock()
        .unwrap()
        .insert(part.clone(), data[..CHUNK_SIZE].to_vec());
    let dir = tempfile::tempdir().unwrap();
    let local = local_source(&dir, &data);
    let reg = TransferRegistry::new();
    let handle = reg.enqueue(
        "ul-relaunch",
        "agent-session",
        TransferDirection::Upload,
        "data.bin",
        REMOTE,
        data.len() as u64,
    );
    let fingerprint = local_fingerprint(&s(&local)).await.expect("source");
    handle.set_source_mtime(fingerprint.mtime);
    let (sink, _) = recording_sink();

    run_ranged_transfer(
        target.clone(),
        TransferDirection::Upload,
        REMOTE.into(),
        s(&local),
        handle.clone(),
        reg,
        sink,
        checkpoint,
    )
    .await;

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(target.file().unwrap(), data);
    assert_eq!(
        target.writes.lock().unwrap().first(),
        Some(&checkpoint),
        "resumed from the partial, not from zero"
    );
}

/// The agent says the destination must not be replaced by a rename (a
/// symbolic link, another hard link, a folder that takes no partial): the
/// upload writes it in place, flags the row, and a cancel keeps the file.
#[tokio::test]
async fn a_destination_the_agent_will_not_replace_is_written_in_place() {
    let plan = PlanAnswer::Plan(ReplacePlan::InPlace { existed: true });
    let target = target_planning(plan, Some(ORIGINAL));
    target.park_write_from.store(2, Ordering::SeqCst);
    let dir = tempfile::tempdir().unwrap();
    let local = local_source(&dir, &content(CHUNK_SIZE * 3));
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "in-place", TransferDirection::Upload);

    let task = spawn_upload(&target, &local, &handle, &reg);
    wait_for(|| target.writes.lock().unwrap().len() >= 2).await;
    assert!(handle.snapshot().in_place);
    assert!(reg.cancel("in-place"));
    task.await.unwrap();

    assert_eq!(
        target.file().map(|f| f.len()),
        Some(CHUNK_SIZE),
        "written in place, and kept on cancel"
    );
    assert!(remote_file(&target, &remote_part("in-place")).is_none());
    assert!(target.replaces.lock().unwrap().is_empty());
}

/// A plan that fails for any reason falls back to the in-place write, and a
/// destination that was not there is removed on cancel as before.
#[tokio::test]
async fn a_failed_plan_falls_back_to_the_in_place_write() {
    let target = target_planning(PlanAnswer::Fails, None);
    let data = content(CHUNK_SIZE + 3);
    let dir = tempfile::tempdir().unwrap();
    let local = local_source(&dir, &data);
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "plan-fails", TransferDirection::Upload);

    spawn_upload(&target, &local, &handle, &reg).await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert!(handle.snapshot().in_place);
    assert_eq!(target.file().unwrap(), data);
    assert!(target.replaces.lock().unwrap().is_empty());
}

/// An agent from before protocol 0.57.0 has no replacing rename (the
/// trait's default): the upload writes in place, exactly as before.
#[tokio::test]
async fn an_agent_that_cannot_replace_keeps_the_in_place_write() {
    let target = MemTarget::with_file(ORIGINAL.to_vec());
    let data = content(CHUNK_SIZE + 3);
    let dir = tempfile::tempdir().unwrap();
    let local = local_source(&dir, &data);
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "old-agent", TransferDirection::Upload);

    spawn_upload(&target, &local, &handle, &reg).await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert!(handle.snapshot().in_place);
    assert_eq!(target.file().unwrap(), data);
    assert_eq!(*target.writes.lock().unwrap(), vec![0, CHUNK_SIZE as u64]);
    assert_eq!(target.files.lock().unwrap().len(), 1, "no partial");
}

/// A download reads the remote file and never plans a replace on it.
#[tokio::test]
async fn a_download_never_plans_a_remote_replace() {
    let data = content(CHUNK_SIZE + 3);
    let target = staging_target(Some(&data));
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("out.bin");
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "dl", TransferDirection::Download);
    let (sink, _) = recording_sink();

    run(
        &target,
        TransferDirection::Download,
        &local,
        &handle,
        &reg,
        sink,
    )
    .await;

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert!(target.plans.lock().unwrap().is_empty());
    assert_eq!(std::fs::read(&local).unwrap(), data);
}

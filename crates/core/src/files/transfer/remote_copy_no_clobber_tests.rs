//! A session→session copy the user did not confirm as a Replace never
//! replaces a file (#7743): a copy onto a destination that exists fails at
//! once — no retries — with an "already exists" refusal and leaves the file
//! as it was, whether the end writes in place or stages and renames. A
//! confirmed Replace overwrites.

use super::*;

const KEPT: &[u8] = b"the file the user already had";

/// Start a copy `src` → `dst` with no-clobber set as `no_clobber`.
fn start(src: Arc<dyn CopyEndpoint>, dst: Arc<dyn CopyEndpoint>, no_clobber: bool) -> Run {
    let registry = TransferRegistry::new();
    let handle = registry.enqueue(ID, "dst", TransferDirection::Upload, "data.bin", DST, 0);
    handle.set_no_clobber(no_clobber);
    let events = Arc::new(Mutex::new(Vec::new()));
    let recorder = events.clone();
    let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
        recorder.lock().expect("events").push(p.clone());
    });
    let task = tokio::spawn(run_copy(
        src,
        dst,
        SRC.to_string(),
        DST.to_string(),
        handle.clone(),
        registry.clone(),
        sink,
        ResumeMode::Resume,
        0,
    ));
    Run {
        registry,
        handle,
        events,
        task,
    }
}

/// The messages of every error event emitted so far.
fn errors(run: &Run) -> Vec<String> {
    run.events
        .lock()
        .expect("events")
        .iter()
        .filter(|p| p.phase == TransferPhase::Error)
        .map(|p| p.message.clone().unwrap_or_default())
        .collect()
}

/// The copy is refused at its first attempt with an "already exists"
/// error, not retried; cancelling the failed row ends it.
async fn refused_once(run: Run) {
    tokio::time::timeout(Duration::from_secs(10), async {
        while errors(&run).is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("the copy is refused");
    assert_eq!(run.handle.snapshot().state, TransferStateTag::Failed);
    assert_eq!(run.handle.snapshot().attempt, 1, "a refusal is not retried");
    let refusal = errors(&run).remove(0);
    assert!(refusal.contains("already exists"), "{refusal}");
    assert!(run.registry.cancel(ID));
    run.finish().await;
}

#[tokio::test]
async fn an_in_place_copy_onto_an_existing_file_refuses_and_writes_nothing() {
    let src = MockEndpoint::server();
    let dst = MockEndpoint::container();
    src.put(SRC, content(MIB + 5, 1), 3);
    dst.put(DST, KEPT.to_vec(), 1);

    refused_once(start(src.clone(), dst.clone(), true)).await;

    assert_eq!(dst.get(DST).as_deref(), Some(KEPT));
    assert!(dst.opens().is_empty(), "the destination was never opened");
}

#[tokio::test]
async fn a_staged_copy_onto_an_existing_file_refuses_and_keeps_it() {
    let src = MockEndpoint::container();
    let dst = Arc::new(MemRanged {
        replaces: true,
        ..MemRanged::default()
    });
    src.put(SRC, content(MIB + 5, 1), 3);
    dst.put(DST, KEPT.to_vec(), 1);

    refused_once(start(src.clone(), dst.endpoint(), true)).await;

    assert_eq!(dst.get(DST).as_deref(), Some(KEPT));
}

#[tokio::test]
async fn a_no_clobber_copy_to_a_free_name_completes() {
    let src = MockEndpoint::server();
    let dst = MockEndpoint::container();
    let data = content(MIB + 5, 1);
    src.put(SRC, data.clone(), 3);

    let events = start(src.clone(), dst.clone(), true).finish().await;

    assert_eq!(terminal(&events), TransferPhase::Done);
    assert_eq!(dst.get(DST).as_deref(), Some(data.as_slice()));
}

#[tokio::test]
async fn a_confirmed_replace_copy_overwrites() {
    let src = MockEndpoint::server();
    let dst = MockEndpoint::container();
    let data = content(MIB + 5, 1);
    src.put(SRC, data.clone(), 3);
    dst.put(DST, KEPT.to_vec(), 1);

    let events = start(src.clone(), dst.clone(), false).finish().await;

    assert_eq!(terminal(&events), TransferPhase::Done);
    assert_eq!(dst.get(DST).as_deref(), Some(data.as_slice()));
}

#[tokio::test]
async fn a_confirmed_replace_staged_copy_overwrites() {
    let src = MockEndpoint::container();
    let dst = Arc::new(MemRanged {
        replaces: true,
        ..MemRanged::default()
    });
    let data = content(MIB + 5, 1);
    src.put(SRC, data.clone(), 3);
    dst.put(DST, KEPT.to_vec(), 1);

    let events = start(src.clone(), dst.endpoint(), false).finish().await;

    assert_eq!(terminal(&events), TransferPhase::Done);
    assert_eq!(dst.get(DST).as_deref(), Some(data.as_slice()));
}

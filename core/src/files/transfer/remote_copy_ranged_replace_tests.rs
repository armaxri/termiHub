//! A remote→remote copy onto an agent end that renames over a file is
//! staged (#7361): the destination keeps its bytes until the copy is done,
//! and a cancel removes only the copy's own partial.

use super::*;

const ORIGINAL: &[u8] = b"the original";

fn replacing_end() -> Arc<MemRanged> {
    Arc::new(MemRanged {
        replaces: true,
        ..MemRanged::default()
    })
}

fn part() -> String {
    crate::files::partial::remote_partial_path(DST, ID)
}

#[tokio::test]
async fn a_copy_onto_a_replacing_agent_end_is_staged_and_moved_into_place() {
    let src = MockEndpoint::container();
    let dst = replacing_end();
    let data = content(MIB + 5, 1);
    src.put(SRC, data.clone(), 3);
    dst.put(DST, ORIGINAL.to_vec(), 1);

    let run = Run::start_ends(src.clone(), dst.endpoint(), 0, None);
    let seen = dst.clone();
    let untouched = Arc::new(Mutex::new(Vec::new()));
    let record = untouched.clone();
    dst.set_hook(Arc::new(move |_| {
        record
            .lock()
            .expect("record")
            .push(seen.get(DST).as_deref() == Some(ORIGINAL));
    }));
    let events = run.finish().await;

    assert_eq!(terminal(&events), TransferPhase::Done);
    assert_eq!(dst.get(DST).as_deref(), Some(data.as_slice()));
    assert_eq!(dst.get(&part()), None, "the partial was moved away");
    let untouched = untouched.lock().expect("record");
    assert!(!untouched.is_empty());
    assert!(
        untouched.iter().all(|kept| *kept),
        "the destination kept its bytes until the copy was done"
    );
}

#[tokio::test]
async fn cancelling_a_copy_onto_a_replacing_agent_end_keeps_the_original() {
    let src = MockEndpoint::container();
    let dst = replacing_end();
    src.put(SRC, content(3 * MIB, 1), 1);
    dst.put(DST, ORIGINAL.to_vec(), 1);

    let run = Run::start_ends(src.clone(), dst.endpoint(), 0, None);
    let registry = run.registry.clone();
    dst.set_hook(once_at(MIB as u64, move || {
        registry.cancel(ID);
    }));
    let events = run.finish().await;

    assert_eq!(terminal(&events), TransferPhase::Cancelled);
    assert_eq!(dst.get(DST).as_deref(), Some(ORIGINAL));
    assert_eq!(dst.get(&part()), None, "only the partial is removed");
}

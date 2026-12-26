//! The durable transfer queue restores a folder copy's group on boot (#9216):
//! a client seed's group is kept with the transfer's record, survives a
//! relaunch, and puts the paused file back under its folder row.

use tempfile::TempDir;

use super::seed_rehydrated_transfers;
use crate::files::transfer::{TransferDirection, TransferPersistenceManager};
use crate::transfers_projection::projection::persist_seed_group;
use crate::transfers_projection::store::{
    TransferDirection as RowDirection, TransferGroup, TransferQueueState, TransferSeed,
    TransferStore,
};

fn group() -> TransferGroup {
    TransferGroup {
        id: "folder-1".to_string(),
        name: "photos".to_string(),
        destination: "/srv/photos".to_string(),
        total_files: Some(12),
        total_bytes: Some(4096),
    }
}

fn seed(id: &str, group: Option<TransferGroup>) -> TransferSeed {
    TransferSeed {
        id: id.to_string(),
        session_id: "sess-a".to_string(),
        direction: RowDirection::Upload,
        name: format!("{id}.jpg"),
        path: None,
        local_path: None,
        total_bytes: None,
        group,
    }
}

fn register(m: &TransferPersistenceManager, id: &str) {
    m.record_registration(
        id,
        "sess-a",
        TransferDirection::Upload,
        &format!("{id}.jpg"),
        &format!("/srv/photos/{id}.jpg"),
        Some(format!("/home/u/photos/{id}.jpg")),
        1024,
    );
}

/// A file of a folder copy cut off by a quit comes back paused under its
/// folder row, with the folder's planned totals (#9215); a loose file stays
/// loose.
#[test]
fn relaunched_folder_copy_files_keep_their_group() {
    let dir = TempDir::new().unwrap();
    {
        let m = TransferPersistenceManager::new_test(dir.path());
        register(&m, "in-folder");
        register(&m, "loose");
        persist_seed_group(Some(&m), &seed("in-folder", Some(group())));
        persist_seed_group(Some(&m), &seed("loose", None));
        // A seed for a transfer that already settled fabricates nothing.
        persist_seed_group(Some(&m), &seed("gone", Some(group())));
        m.flush();
    }

    let relaunched = TransferPersistenceManager::new_test(dir.path());
    let rehydrated = relaunched.load_incomplete_as_paused();
    assert_eq!(
        rehydrated.len(),
        2,
        "no record is fabricated for a settled seed"
    );

    let store = TransferStore::new();
    seed_rehydrated_transfers(&store, rehydrated, &Default::default());

    let row = store.get("in-folder").expect("folder file restored");
    assert_eq!(row.state, TransferQueueState::Paused);
    assert_eq!(row.group, Some(group()));
    assert_eq!(store.get("loose").expect("loose file restored").group, None);
}

/// A later seed carrying the planned totals (#9215) replaces the group the
/// first seed kept, so the relaunched row still knows the folder's size.
#[test]
fn a_later_seed_with_planned_totals_replaces_the_kept_group() {
    let dir = TempDir::new().unwrap();
    {
        let m = TransferPersistenceManager::new_test(dir.path());
        register(&m, "t1");
        let unplanned = TransferGroup {
            total_files: None,
            total_bytes: None,
            ..group()
        };
        persist_seed_group(Some(&m), &seed("t1", Some(unplanned)));
        persist_seed_group(Some(&m), &seed("t1", Some(group())));
        m.flush();
    }
    let relaunched = TransferPersistenceManager::new_test(dir.path());
    let rehydrated = relaunched.load_incomplete_as_paused();
    assert_eq!(rehydrated[0].folder_group, Some(group()));
}

/// A queue written before the group was kept still loads; its files come back
/// as loose rows.
#[test]
fn a_record_written_before_the_group_was_kept_loads_as_a_loose_row() {
    let dir = TempDir::new().unwrap();
    std::fs::write(
        dir.path().join("transfers.json"),
        r#"{"version":"1","transfers":[{"transferId":"old","sessionId":"sess-a",
"direction":"upload","fileName":"old.jpg","remotePath":"/srv/old.jpg",
"localPath":"/home/u/old.jpg","status":"active","transferred":10,"total":100,
"resumeOffset":10,"createdAtMs":1,"updatedAtMs":2,"groupId":"cancel-1"}]}"#,
    )
    .unwrap();

    let m = TransferPersistenceManager::new_test(dir.path());
    let rehydrated = m.load_incomplete_as_paused();
    assert_eq!(rehydrated.len(), 1, "the old record still loads");
    assert_eq!(rehydrated[0].folder_group, None);

    let store = TransferStore::new();
    seed_rehydrated_transfers(&store, rehydrated, &Default::default());
    let row = store.get("old").expect("old record restored");
    assert_eq!(row.state, TransferQueueState::Paused);
    assert_eq!(row.group, None);
}

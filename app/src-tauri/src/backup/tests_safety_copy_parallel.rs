//! Parallel writers of the safety-copy index (#10041). The async undo and the
//! sync notice, kept and delete flows can drop copies at the same time; each
//! must keep its change instead of saving an older `copies.json` over another.

use std::collections::HashSet;

use super::safety_copy::{self, SafetyCopyRecord, SafetyKeys as _, INDEX_FILE, SAFETY_DIR};
use super::tests_safety_copy::Keys;
use crate::credential::biometric_slot::SecretSlot as _;

const COPIES: usize = 24;
const DROPPED: usize = 16;

fn record(i: usize) -> SafetyCopyRecord {
    let id = uuid::Uuid::new_v4().to_string();
    SafetyCopyRecord {
        file_name: format!("{}2027-01-01-000000-{i:08}.json", safety_copy::FILE_PREFIX),
        id,
        created_at: chrono::Utc::now().to_rfc3339(),
        source: "backup.json".into(),
        sections: vec!["Macros".into()],
        credentials: false,
    }
}

fn index_ids(dir: &std::path::Path) -> HashSet<String> {
    let text = std::fs::read_to_string(dir.join(SAFETY_DIR).join(INDEX_FILE)).unwrap();
    let records: Vec<SafetyCopyRecord> = serde_json::from_str(&text).unwrap();
    records.into_iter().map(|r| r.id).collect()
}

/// #10041: copies dropped on several threads at once all leave the index,
/// and every copy nobody dropped stays listed with its key.
#[test]
fn parallel_drops_keep_every_index_change() {
    let dir = tempfile::TempDir::new().unwrap();
    let keys = Keys::default();
    let records: Vec<SafetyCopyRecord> = (0..COPIES).map(record).collect();
    let safety = dir.path().join(SAFETY_DIR);
    std::fs::create_dir_all(&safety).unwrap();
    std::fs::write(
        safety.join(INDEX_FILE),
        serde_json::to_string(&records).unwrap(),
    )
    .unwrap();
    for r in &records {
        std::fs::write(safety_copy::copy_path(dir.path(), r), "{}").unwrap();
        keys.slot(&r.id).write("key").unwrap();
    }

    let barrier = std::sync::Barrier::new(DROPPED);
    std::thread::scope(|scope| {
        for r in &records[..DROPPED] {
            let (dir, keys, barrier) = (dir.path(), &keys, &barrier);
            scope.spawn(move || {
                barrier.wait();
                safety_copy::abandon(dir, r, keys);
            });
        }
    });

    let kept: HashSet<String> = records[DROPPED..].iter().map(|r| r.id.clone()).collect();
    assert_eq!(index_ids(dir.path()), kept, "an index change was lost");
    for r in &records[DROPPED..] {
        assert!(
            keys.slot(&r.id).read().unwrap().is_some(),
            "a kept key went"
        );
    }
    assert_eq!(keys.count(), kept.len(), "a dropped copy's key was left");
}

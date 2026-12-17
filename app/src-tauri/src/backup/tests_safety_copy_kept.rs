//! The kept safety copy stays usable after its notice is closed (#7895):
//! Settings ▸ Backup & restore lists it and can undo the restore or delete it
//! until the retention rule removes it. Temp dirs and in-memory key slots only.

use serde_json::Value;

use super::safety_copy::{self, SafetyNoticeKind, NOTICE_FILE, SAFETY_DIR};
use super::tests::{populate, read_doc, write_doc};
use super::tests_safety_copy::{
    backup_json, boot, copies, macro_names, replace_macros, restore_with_copy, Keys,
};

/// A restore of the macros with a safety copy, applied, its notice closed.
fn restored_and_closed(dir: &std::path::Path, keys: &Keys) {
    populate(dir);
    restore_with_copy(dir, &backup_json(None), &replace_macros(), None, keys).unwrap();
    boot(dir);
    safety_copy::dismiss(dir).unwrap();
}

#[test]
fn nothing_is_kept_before_any_restore() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    assert!(safety_copy::kept(dir.path(), &Keys::default()).is_none());
}

#[test]
fn a_closed_notice_still_lists_the_kept_copy_with_its_expiry() {
    let dir = tempfile::tempdir().unwrap();
    let keys = Keys::default();
    restored_and_closed(dir.path(), &keys);

    assert!(safety_copy::notice(dir.path(), &keys).is_none());
    let kept = safety_copy::kept(dir.path(), &keys).expect("the copy is still offered");
    assert_eq!(kept.kind, SafetyNoticeKind::Restored);
    assert_eq!(kept.record.source, "old-laptop.json");
    assert_eq!(kept.record.sections, vec!["Macros"]);
    assert!(std::path::Path::new(&kept.path).is_file());
    let created = chrono::DateTime::parse_from_rfc3339(&kept.record.created_at).unwrap();
    let expires = chrono::DateTime::parse_from_rfc3339(&kept.expires_at).unwrap();
    assert_eq!(
        expires - created,
        chrono::Duration::days(safety_copy::RETENTION_DAYS)
    );
}

#[test]
fn the_open_notice_also_says_until_when() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let keys = Keys::default();
    restore_with_copy(
        dir.path(),
        &backup_json(None),
        &replace_macros(),
        None,
        &keys,
    )
    .unwrap();
    boot(dir.path());
    let notice = safety_copy::notice(dir.path(), &keys).unwrap();
    assert!(!notice.expires_at.is_empty());
    assert_eq!(safety_copy::kept(dir.path(), &keys), Some(notice));
}

#[test]
fn the_kept_copy_undoes_the_restore_after_the_notice_closed() {
    let dir = tempfile::tempdir().unwrap();
    let keys = Keys::default();
    restored_and_closed(dir.path(), &keys);
    assert_eq!(macro_names(dir.path()), vec!["Backup macro"]);

    // Later, from Settings: the same sealed, all-or-nothing undo as the notice.
    let result = safety_copy::undo(dir.path(), None, &keys).unwrap();
    assert!(result.restart_required);
    boot(dir.path());
    assert!(!macro_names(dir.path()).contains(&"Backup macro".to_string()));
    assert!(
        copies(dir.path()).is_empty(),
        "an applied undo drops the copy"
    );
    assert!(safety_copy::kept(dir.path(), &keys).is_none());
    // Reading it ran the queued key cleanup.
    assert_eq!(keys.count(), 0, "and its key");
    // The "Restore undone" notice is shown once more after the restart.
    assert_eq!(
        safety_copy::notice(dir.path(), &keys).map(|n| n.kind),
        Some(SafetyNoticeKind::Undone)
    );
}

#[test]
fn deleting_the_kept_copy_removes_it_from_the_list() {
    let dir = tempfile::tempdir().unwrap();
    let keys = Keys::default();
    restored_and_closed(dir.path(), &keys);

    safety_copy::delete(dir.path(), &keys);
    assert!(safety_copy::kept(dir.path(), &keys).is_none());
    assert!(copies(dir.path()).is_empty());
    assert_eq!(keys.count(), 0);
}

#[test]
fn an_expired_kept_copy_is_no_longer_listed() {
    let dir = tempfile::tempdir().unwrap();
    let keys = Keys::default();
    restored_and_closed(dir.path(), &keys);
    let notice_path = format!("{SAFETY_DIR}/{NOTICE_FILE}");
    let mut notice = read_doc(dir.path(), &notice_path);
    let old = chrono::Utc::now() - chrono::Duration::days(safety_copy::RETENTION_DAYS + 1);
    notice["record"]["createdAt"] = Value::String(old.to_rfc3339());
    write_doc(dir.path(), &notice_path, &notice);

    assert!(safety_copy::kept(dir.path(), &keys).is_none());
    assert!(copies(dir.path()).is_empty());
    assert_eq!(keys.count(), 0);
}

#[test]
fn a_missing_copy_file_is_not_offered() {
    let dir = tempfile::tempdir().unwrap();
    let keys = Keys::default();
    restored_and_closed(dir.path(), &keys);
    for name in copies(dir.path()) {
        std::fs::remove_file(dir.path().join(SAFETY_DIR).join(name)).unwrap();
    }
    assert!(safety_copy::kept(dir.path(), &keys).is_none());
}

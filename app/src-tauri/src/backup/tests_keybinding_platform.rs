//! A backup records the platform it was made on, and a settings restore marks
//! the restored keyboard shortcuts for the frontend to check (#8935).

use serde_json::{json, Value};

use super::restore;
use super::tests::{
    at_current, build, choice, no_creds, options, raw_backup, read_doc, request, restore_and_boot,
    write_doc,
};
use super::*;
use crate::credential::vault::ConflictStrategy;

/// A settings section with the given keybinding overrides.
fn settings_section(overrides: Value) -> BackupSection {
    let mut doc = json!({"theme": "dark"});
    if !overrides.is_null() {
        doc["keybindingOverrides"] = overrides;
    }
    let doc = at_current("settings.json", doc);
    let spec = sections::spec("settings").unwrap();
    BackupSection {
        id: "settings".into(),
        schema_version: spec.current_version,
        data: doc,
        details: None,
    }
}

/// An unencrypted backup of `section`, stamped with `platform` (none for a
/// backup from before the field).
fn backup_from(platform: Option<&str>, section: BackupSection) -> String {
    let json = raw_backup(vec![section], BACKUP_FORMAT_VERSION);
    let mut file: Value = serde_json::from_str(&json).unwrap();
    if let Some(platform) = platform {
        file["platform"] = json!(platform);
    }
    file.to_string()
}

fn mac_overrides() -> Value {
    json!([{"action": "open-settings", "key": "Cmd+Shift+K"}])
}

fn restore_settings(json: &str) -> Value {
    let dst = tempfile::tempdir().unwrap();
    let req = request(vec![choice(
        "settings",
        RestoreMode::Replace,
        ConflictStrategy::Skip,
    )]);
    restore_and_boot(json, dst.path(), &req);
    read_doc(dst.path(), "settings.json")
}

/// The platform other than this one's family: a Mac here gets a Linux backup.
fn other_platform() -> &'static str {
    if current_platform() == "mac" {
        "linux"
    } else {
        "mac"
    }
}

#[test]
fn an_export_records_the_platform_it_was_made_on() {
    let src = tempfile::tempdir().unwrap();
    write_doc(
        src.path(),
        "settings.json",
        &at_current("settings.json", json!({"theme": "dark"})),
    );
    for encrypt in [false, true] {
        let json = build(src.path(), &options(&["settings"], encrypt, false), None);
        let file: Value = serde_json::from_str(&json).unwrap();
        assert_eq!(file["platform"], current_platform());
        assert_eq!(
            restore::open(&json, Some(super::tests::PASSPHRASE))
                .unwrap()
                .platform
                .as_deref(),
            Some(current_platform())
        );
    }
}

#[test]
fn a_mac_backup_marks_its_shortcuts_with_the_mac_platform() {
    let doc = restore_settings(&backup_from(Some("mac"), settings_section(mac_overrides())));
    assert_eq!(doc["keybindingOverrides"], mac_overrides());
    assert_eq!(doc["pendingKeybindingRestore"], json!({"platform": "mac"}));
}

#[test]
fn an_old_backup_without_a_platform_still_restores_and_is_marked() {
    let json = backup_from(None, settings_section(mac_overrides()));
    let file: Value = serde_json::from_str(&json).unwrap();
    assert!(file.get("platform").is_none());
    let doc = restore_settings(&json);
    assert_eq!(doc["theme"], "dark");
    assert_eq!(doc["keybindingOverrides"], mac_overrides());
    assert_eq!(doc["pendingKeybindingRestore"], json!({}));
}

#[test]
fn an_unknown_platform_reads_as_none() {
    let json = backup_from(Some("amiga"), settings_section(mac_overrides()));
    assert_eq!(restore::open(&json, None).unwrap().platform, None);
    assert_eq!(
        restore_settings(&json)["pendingKeybindingRestore"],
        json!({})
    );
}

#[test]
fn settings_without_shortcuts_get_no_mark() {
    let doc = restore_settings(&backup_from(Some("mac"), settings_section(Value::Null)));
    assert!(doc.get("pendingKeybindingRestore").is_none());
    let doc = restore_settings(&backup_from(Some("mac"), settings_section(json!([]))));
    assert!(doc.get("pendingKeybindingRestore").is_none());
}

#[test]
fn the_mark_never_goes_into_a_backup() {
    let src = tempfile::tempdir().unwrap();
    write_doc(
        src.path(),
        "settings.json",
        &at_current(
            "settings.json",
            json!({"keybindingOverrides": mac_overrides(),
                   "pendingKeybindingRestore": {"platform": "mac"}}),
        ),
    );
    let json = build(src.path(), &options(&["settings"], false, false), None);
    assert!(!json.contains("pendingKeybindingRestore"));
    assert!(json.contains("Cmd+Shift+K"));
}

#[test]
fn the_preview_says_shortcuts_from_another_platform_are_converted() {
    let notes_for = |platform: Option<&str>| {
        let json = backup_from(platform, settings_section(mac_overrides()));
        let opened = restore::open(&json, None).unwrap();
        let dst = tempfile::tempdir().unwrap();
        restore::plan(&opened, dst.path(), no_creds).sections[0]
            .notes
            .clone()
    };
    let shortcut_note = |notes: &[String]| notes.iter().any(|n| n.contains("keyboard shortcuts"));
    let other = notes_for(Some(other_platform()));
    assert!(shortcut_note(&other), "{other:?}");
    assert!(!shortcut_note(&notes_for(Some(current_platform()))));
    assert!(!shortcut_note(&notes_for(None)));
}

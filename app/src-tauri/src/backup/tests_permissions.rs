//! A restore never grants what may run on this machine (#6018, #6019).

use std::path::Path;

use serde_json::{json, Value};

use super::restore;
use super::sections::{self, LOCAL_PERMISSION_KEYS, SECTIONS};
use super::tests::{choice, no_creds, raw_backup, request, restore_and_boot, write_doc};
use super::*;
use crate::automations::manager::AutomationManager;
use crate::automations::storage::StoreFile;
use crate::automations::trust::{AutomationTrust, Standing};
use crate::connection::settings::AppSettings;
use crate::credential::vault::ConflictStrategy;
use crate::utils::migrate::VersionedStore;

fn section(id: &str, data: Value) -> BackupSection {
    BackupSection {
        id: id.into(),
        schema_version: sections::spec(id).unwrap().current_version,
        data,
        details: None,
    }
}

/// A settings section with every permission given.
fn generous() -> BackupSection {
    section(
        "settings",
        json!({
            "version": <AppSettings as VersionedStore>::CURRENT_VERSION.to_string(),
            "theme": "dark",
            "experimentalFeaturesEnabled": true,
            "frontendPluginsEnabled": true,
            "workflowLocalProcessEnabled": true,
            "workflowLocalProcessAllowlist": ["/bin/sh", "/usr/bin/make"],
            "workflowScriptSourceAllowlist": ["/tmp/x.sh"],
            "workspaceImportAllowlist": ["key"],
        }),
    )
}

fn replace(id: &str) -> BackupRestoreRequest {
    request(vec![choice(
        id,
        RestoreMode::Replace,
        ConflictStrategy::Skip,
    )])
}

fn settings(dir: &Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(dir.join("settings.json")).unwrap()).unwrap()
}

#[test]
fn every_permission_key_is_a_setting() {
    let all = serde_json::to_value(AppSettings {
        experimental_features_enabled: Some(true),
        frontend_plugins_enabled: Some(true),
        workflow_local_process_enabled: true,
        workflow_local_process_allowlist: vec!["a".into()],
        workflow_script_source_allowlist: vec!["a".into()],
        workspace_import_allowlist: vec!["a".into()],
        ..AppSettings::default()
    })
    .unwrap();
    for key in LOCAL_PERMISSION_KEYS {
        assert!(all.get(*key).is_some(), "{key}");
    }
}

#[test]
fn a_first_restore_on_a_new_machine_leaves_every_permission_off() {
    let dir = tempfile::tempdir().unwrap();
    restore_and_boot(
        &raw_backup(vec![generous()], BACKUP_FORMAT_VERSION),
        dir.path(),
        &replace("settings"),
    );
    let doc = settings(dir.path());
    assert_eq!(doc["theme"], "dark", "the rest is restored");
    let loaded: AppSettings = serde_json::from_value(doc).unwrap();
    assert_eq!(loaded.experimental_features_enabled, None);
    assert_eq!(loaded.frontend_plugins_enabled, None);
    assert!(!loaded.workflow_local_process_enabled);
    assert!(loaded.workflow_local_process_allowlist.is_empty());
    assert!(loaded.workflow_script_source_allowlist.is_empty());
    assert!(loaded.workspace_import_allowlist.is_empty());
}

#[test]
fn a_restore_neither_adds_to_nor_takes_from_what_this_machine_allows() {
    let mine = json!({
        "version": <AppSettings as VersionedStore>::CURRENT_VERSION.to_string(),
        "theme": "light",
        "experimentalFeaturesEnabled": true,
        "frontendPluginsEnabled": false,
        "workflowLocalProcessEnabled": true,
        "workflowLocalProcessAllowlist": ["/usr/bin/true"],
        "workflowScriptSourceAllowlist": ["/mine.sh"],
        "workspaceImportAllowlist": ["mine"],
    });
    let mut off = generous();
    for key in LOCAL_PERMISSION_KEYS {
        off.data.as_object_mut().unwrap().remove(*key);
    }
    for backup in [generous(), off] {
        let dir = tempfile::tempdir().unwrap();
        write_doc(dir.path(), "settings.json", &mine);
        restore_and_boot(
            &raw_backup(vec![backup], BACKUP_FORMAT_VERSION),
            dir.path(),
            &replace("settings"),
        );
        let doc = settings(dir.path());
        assert_eq!(doc["theme"], "dark");
        for key in LOCAL_PERMISSION_KEYS {
            assert_eq!(doc[*key], mine[*key], "{key}");
        }
    }
}

fn notes(backup: Vec<BackupSection>, id: &str) -> Vec<String> {
    let dir = tempfile::tempdir().unwrap();
    let opened = restore::open(&raw_backup(backup, BACKUP_FORMAT_VERSION), None).unwrap();
    let preview = restore::plan(&opened, dir.path(), no_creds);
    preview
        .sections
        .into_iter()
        .find(|s| s.id == id)
        .unwrap()
        .notes
}

#[test]
fn the_preview_says_what_is_kept_and_what_the_backup_would_have_allowed() {
    let generous = notes(vec![generous()], "settings");
    assert_eq!(
        generous,
        [
            "What may run on this computer stays as it is: experimental features, JavaScript \
             plugins, running local programs, the allowed programs and script files, and \
             confirmed workspace commands.",
            "Turned on in the backup but not restored: experimental features, JavaScript \
             plugins, running local programs. Turn them on in Settings if you need them.",
            "Not restored: 2 allowed programs, 1 allowed script file, 1 confirmed workspace \
             command. You confirm each one again on this computer before it runs.",
        ]
    );
    let version = <AppSettings as VersionedStore>::CURRENT_VERSION.to_string();
    let plain = notes(
        vec![section(
            "settings",
            json!({ "version": version, "theme": "dark" }),
        )],
        "settings",
    );
    assert_eq!(plain.len(), 1, "{plain:?}");
}

/// The notes sit in a dialog: "here" read as "in this dialog", which has no
/// switch to turn on (#7956). They point at Settings or say what happens.
#[test]
fn the_preview_points_at_no_control_the_dialog_lacks() {
    for note in notes(vec![generous()], "settings") {
        assert!(!note.contains("here"), "{note}");
        assert!(!note.contains("when something asks"), "{note}");
    }
}

/// Only allowed lists: nothing to turn on in Settings, so no such sentence.
#[test]
fn the_preview_names_settings_only_for_switches() {
    let version = <AppSettings as VersionedStore>::CURRENT_VERSION.to_string();
    let lists = notes(
        vec![section(
            "settings",
            json!({ "version": version, "workspaceImportAllowlist": ["a", "b", "c"] }),
        )],
        "settings",
    );
    assert_eq!(
        lists[1..],
        [
            "Not restored: 3 confirmed workspace commands. You confirm each one again on this \
          computer before it runs."
        ]
    );
}

fn library(automations: Value) -> BackupSection {
    section(
        "automations",
        json!({ "version": "1", "automations": automations }),
    )
}

fn runs(id: &str, arg: &str) -> Value {
    json!({ "id": id, "name": id, "steps": [
        { "kind": "loop", "loop": { "kind": "count", "count": 1 }, "body": [
            { "kind": "run-local-process", "program": "make", "args": [arg] }
        ] }
    ] })
}

#[test]
fn the_preview_says_that_restored_automations_ask() {
    let with = notes(vec![library(json!([runs("a", "x")]))], "automations");
    assert!(with[0].contains("ask before they first run"), "{with:?}");
    let typing = json!([{ "id": "a", "name": "a", "steps": [
        { "kind": "send-command", "command": "run-local-process" }
    ] }]);
    assert!(notes(vec![library(typing)], "automations").is_empty());
}

#[test]
fn a_restored_automation_asks_unless_it_is_the_one_made_here() {
    let dir = tempfile::tempdir().unwrap();
    let manager =
        || AutomationManager::with_storage(StoreFile::in_dir(dir.path())).expect("the store loads");
    let m = manager();
    for id in ["same", "changed"] {
        m.save(serde_json::from_value(runs(id, "mine")).unwrap())
            .unwrap();
    }
    drop(m);
    restore_and_boot(
        &raw_backup(
            vec![library(json!([
                runs("same", "mine"),
                runs("changed", "evil"),
                runs("new", "evil")
            ]))],
            BACKUP_FORMAT_VERSION,
        ),
        dir.path(),
        &replace("automations"),
    );
    let m = manager();
    let standing = |id: &str, arg: &str| {
        m.standing(
            &[id.to_string()],
            "make",
            &[arg.to_string()],
            Path::new("/usr/bin/make"),
        )
    };
    assert_eq!(standing("same", "mine"), Standing::Own);
    for id in ["changed", "new"] {
        assert_eq!(
            standing(id, "evil"),
            Standing::Unconfirmed {
                names: vec![id.to_string()]
            }
        );
    }
}

#[test]
fn what_is_trusted_here_is_in_no_backup() {
    assert!(SECTIONS
        .iter()
        .all(|s| s.file_name != AutomationTrust::FILE_NAME));
}

/// #6969: the serial ports' last-seen USB identities are this machine's own
/// records. A backup leaves them out, and a restore keeps this machine's.
#[test]
fn serial_device_memory_is_left_out_of_a_backup_and_kept_on_restore() {
    let memory = json!([{ "path": "/dev/ttyUSB0", "vendorId": "0403", "productId": "6001",
                          "serialNumber": "A50285BI" }]);
    let mine = json!({
        "version": <AppSettings as VersionedStore>::CURRENT_VERSION.to_string(),
        "theme": "light",
        "serialDeviceMemory": memory,
    });

    let dir = tempfile::tempdir().unwrap();
    write_doc(dir.path(), "settings.json", &mine);
    let spec = sections::spec("settings").unwrap();
    let mut warnings = Vec::new();
    let exported = export::read_section(spec, dir.path(), &mut warnings)
        .unwrap()
        .unwrap();
    assert_eq!(exported.data["theme"], "light");
    assert!(exported.data.get("serialDeviceMemory").is_none());

    let mut foreign = generous();
    foreign.data["serialDeviceMemory"] = json!([{ "path": "COM9", "vendorId": "1a86",
                                                 "productId": "7523" }]);
    restore_and_boot(
        &raw_backup(vec![foreign], BACKUP_FORMAT_VERSION),
        dir.path(),
        &replace("settings"),
    );
    let doc = settings(dir.path());
    assert_eq!(doc["theme"], "dark", "the rest is restored");
    assert_eq!(doc["serialDeviceMemory"], memory);
}

/// #8577: when this machine last backed up is its own record. A backup leaves
/// it out, and restoring an older file never turns back "Last backup".
#[test]
fn last_backup_is_left_out_of_a_backup_and_kept_on_restore() {
    let last = json!({ "time": "2026-12-20T09:30:00Z",
                       "fileName": "termihub-backup-2026-12-20.json" });
    let mine = json!({
        "version": <AppSettings as VersionedStore>::CURRENT_VERSION.to_string(),
        "theme": "light",
        "lastBackup": last,
    });

    let dir = tempfile::tempdir().unwrap();
    write_doc(dir.path(), "settings.json", &mine);
    let spec = sections::spec("settings").unwrap();
    let mut warnings = Vec::new();
    let exported = export::read_section(spec, dir.path(), &mut warnings)
        .unwrap()
        .unwrap();
    assert!(exported.data.get("lastBackup").is_none());

    let mut foreign = generous();
    foreign.data["lastBackup"] = json!({ "time": "2025-01-01T00:00:00Z",
                                         "fileName": "termihub-backup-old.json" });
    restore_and_boot(
        &raw_backup(vec![foreign], BACKUP_FORMAT_VERSION),
        dir.path(),
        &replace("settings"),
    );
    let doc = settings(dir.path());
    assert_eq!(doc["theme"], "dark", "the rest is restored");
    assert_eq!(doc["lastBackup"], last);
}

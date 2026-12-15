//! Tests for the imported-session local path checks (#7196). Key files are
//! created as empty files in temp dirs; nothing under the real `~/.ssh` is
//! touched and no key content is read.

use std::path::Path;

use serde_json::{json, Value};

use super::*;
use crate::commands::mobaxterm_import::MobaxtermSession;

/// The real file system with a fixed serial port list.
struct FsWithPorts(Vec<String>);

impl LocalProbe for FsWithPorts {
    fn is_file(&self, path: &Path) -> bool {
        path.is_file()
    }
    fn is_dir(&self, path: &Path) -> bool {
        path.is_dir()
    }
    fn serial_port_present(&self, port: &str) -> bool {
        port_in_list(port, &self.0)
    }
}

fn probe() -> FsWithPorts {
    FsWithPorts(vec!["/dev/tty.usbserial-1".to_string()])
}

fn session(connection_type: &str, settings: Value) -> MobaxtermSession {
    MobaxtermSession {
        key: "s".into(),
        name: "s".into(),
        folder_path: Vec::new(),
        session_type: "SSH".into(),
        target: String::new(),
        connection_type: Some(connection_type.into()),
        settings: Some(settings),
        skip_reason: None,
        terminal_options: None,
        notes: Vec::new(),
        missing_local: Vec::new(),
    }
}

fn touch(dir: &Path, name: &str) -> String {
    let path = dir.join(name);
    std::fs::write(&path, b"").expect("create file");
    path.to_string_lossy().into_owned()
}

fn missing(kind: &str, setting: &str, path: &str) -> MissingLocalPath {
    MissingLocalPath {
        kind: kind.into(),
        setting: setting.into(),
        path: path.into(),
    }
}

#[test]
fn windows_key_path_from_another_computer_is_missing() {
    let s = session("ssh", json!({"keyPath": r"C:\Users\me\.ssh\id.ppk"}));
    assert_eq!(
        missing_local(&s, &probe()),
        vec![missing("keyFile", "/keyPath", r"C:\Users\me\.ssh\id.ppk")]
    );
}

#[test]
fn existing_key_file_is_not_reported() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = touch(dir.path(), "id_ed25519");
    let s = session("ssh", json!({"keyPath": key}));
    assert!(missing_local(&s, &probe()).is_empty());
}

#[test]
fn a_folder_is_not_a_key_file() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().to_string_lossy().into_owned();
    let s = session("ssh", json!({"keyPath": path}));
    assert_eq!(missing_local(&s, &probe()).len(), 1);
}

#[test]
fn jump_host_and_tunnel_keys_are_checked() {
    let dir = tempfile::tempdir().expect("tempdir");
    let here = touch(dir.path(), "here.key");
    let s = session(
        "vnc",
        json!({
            "sshKeyPath": "/nowhere/tunnel.key",
            "proxyJump": [
                {"host": "a", "keyPath": here},
                {"host": "b", "keyPath": "/nowhere/hop.key"},
                {"host": "c", "authMethod": "password"}
            ]
        }),
    );
    assert_eq!(
        missing_local(&s, &probe()),
        vec![
            missing("keyFile", "/sshKeyPath", "/nowhere/tunnel.key"),
            missing("keyFile", "/proxyJump/1/keyPath", "/nowhere/hop.key"),
        ]
    );
}

#[test]
fn empty_key_path_is_ignored() {
    let s = session("ssh", json!({"keyPath": "  ", "authMethod": "key"}));
    assert!(missing_local(&s, &probe()).is_empty());
}

#[test]
fn absent_serial_port_is_missing_and_present_one_is_not() {
    let com = session("serial", json!({"port": "COM3"}));
    assert_eq!(
        missing_local(&com, &probe()),
        vec![missing("serialPort", "/port", "COM3")]
    );
    let here = session("serial", json!({"port": "/dev/tty.usbserial-1"}));
    assert!(missing_local(&here, &probe()).is_empty());
}

#[test]
fn port_setting_of_other_types_is_not_a_serial_port() {
    let s = session("ssh", json!({"host": "h", "port": 22}));
    assert!(missing_local(&s, &probe()).is_empty());
}

#[test]
fn missing_start_folder_is_reported_and_existing_one_is_not() {
    let dir = tempfile::tempdir().expect("tempdir");
    let gone = session("local", json!({"startingDirectory": r"D:\projects"}));
    assert_eq!(
        missing_local(&gone, &probe()),
        vec![missing("startFolder", "/startingDirectory", r"D:\projects")]
    );
    let here = session(
        "local",
        json!({"startingDirectory": dir.path().to_string_lossy()}),
    );
    assert!(missing_local(&here, &probe()).is_empty());
}

#[test]
fn skipped_sessions_get_no_notes() {
    let mut s = session("ssh", json!({}));
    s.settings = None;
    s.connection_type = None;
    let mut sessions = vec![s];
    annotate_missing_local(&mut sessions, &probe());
    assert!(sessions[0].missing_local.is_empty());
}

#[test]
fn annotate_fills_every_row() {
    let mut sessions = vec![
        session("ssh", json!({"keyPath": "/nowhere/a.key"})),
        session("serial", json!({"port": "COM9"})),
    ];
    annotate_missing_local(&mut sessions, &probe());
    assert_eq!(sessions[0].missing_local.len(), 1);
    assert_eq!(sessions[1].missing_local[0].kind, "serialPort");
}

#[test]
fn missing_local_is_left_out_of_the_json_when_empty() {
    let s = session("ssh", json!({}));
    let value = serde_json::to_value(&s).expect("serialize");
    assert!(value.get("missingLocal").is_none());
}

#[test]
fn file_name_of_handles_both_separators() {
    assert_eq!(file_name_of(r"C:\Users\me\.ssh\id.ppk"), Some("id.ppk"));
    assert_eq!(file_name_of("/home/me/.ssh/id_rsa"), Some("id_rsa"));
    assert_eq!(file_name_of("id_rsa"), Some("id_rsa"));
    assert_eq!(file_name_of(r"C:\keys\"), None);
    assert_eq!(file_name_of(".."), None);
}

#[test]
fn locate_finds_files_by_name_in_the_picked_folder() {
    let dir = tempfile::tempdir().expect("tempdir");
    let deploy = touch(dir.path(), "deploy.ppk");
    let paths = vec![
        r"C:\keys\deploy.ppk".to_string(),
        r"C:\keys\other.ppk".to_string(),
        "/old/home/deploy.ppk".to_string(),
        r"C:\keys\deploy.ppk".to_string(),
    ];
    let located = locate_in_folder(dir.path(), &paths, &probe());
    assert_eq!(
        located,
        vec![
            LocatedKeyFile {
                original: r"C:\keys\deploy.ppk".into(),
                found: deploy.clone(),
            },
            LocatedKeyFile {
                original: "/old/home/deploy.ppk".into(),
                found: deploy,
            },
        ]
    );
}

#[test]
fn locate_ignores_folders_of_the_same_name() {
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::create_dir(dir.path().join("id.ppk")).expect("mkdir");
    let located = locate_in_folder(dir.path(), &[r"C:\k\id.ppk".to_string()], &probe());
    assert!(located.is_empty());
}

#[test]
fn locate_command_rejects_a_non_folder() {
    let dir = tempfile::tempdir().expect("tempdir");
    let file = touch(dir.path(), "f");
    assert!(locate_import_key_files(file, vec![]).is_err());
}

#[test]
fn locate_command_finds_a_key_in_a_real_folder() {
    let dir = tempfile::tempdir().expect("tempdir");
    touch(dir.path(), "id.ppk");
    let located = locate_import_key_files(
        dir.path().to_string_lossy().into_owned(),
        vec![r"C:\k\id.ppk".to_string()],
    )
    .expect("locate");
    assert_eq!(located.len(), 1);
}

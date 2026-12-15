//! Tests for the PuTTY session mapping and preview (#6583).

use serde_json::{json, Value};

use super::mapping::{map_session, Outcome};
use super::preview_source;
use super::source::{PuttySource, RawPuttySession, RegValue};
use crate::commands::mobaxterm_import::trusted_hosts::NothingTrusted;

/// A session from `(name, value)` pairs; numbers become `REG_DWORD`s.
fn session(name: &str, values: &[(&str, Value)]) -> RawPuttySession {
    let mut s = RawPuttySession::new(name);
    for (key, value) in values {
        let value = match value {
            Value::Number(n) => RegValue::Dword(n.as_u64().unwrap_or_default() as u32),
            Value::String(s) => RegValue::Str(s.clone()),
            other => panic!("unsupported fixture value {other}"),
        };
        s.insert(key, value);
    }
    s
}

fn settings(session: &RawPuttySession) -> (&'static str, Value) {
    match map_session(session, &[]).outcome {
        Outcome::Import {
            connection_type,
            settings,
        } => (connection_type, settings),
        Outcome::Skip(reason) => panic!("{} skipped: {reason}", session.name),
    }
}

fn skip_reason(session: &RawPuttySession) -> String {
    match map_session(session, &[]).outcome {
        Outcome::Skip(reason) => reason,
        Outcome::Import { .. } => panic!("{} must be skipped", session.name),
    }
}

#[test]
fn ssh_with_user_port_and_key() {
    let s = session(
        "web",
        &[
            ("Protocol", json!("ssh")),
            ("HostName", json!("web.example.com")),
            ("PortNumber", json!(2222)),
            ("UserName", json!("deploy")),
            ("PublicKeyFile", json!(r"C:\keys\deploy.ppk")),
        ],
    );
    let mapped = map_session(&s, &[]);
    assert_eq!(mapped.session_type, "SSH");
    assert_eq!(mapped.target, "deploy@web.example.com:2222");
    assert!(mapped.notes.is_empty(), "{:?}", mapped.notes);
    let (kind, settings) = settings(&s);
    assert_eq!(kind, "ssh");
    assert_eq!(
        settings,
        json!({
            "host": "web.example.com",
            "port": 2222,
            "username": "deploy",
            "authMethod": "key",
            "keyPath": r"C:\keys\deploy.ppk",
        })
    );
}

#[test]
fn protocol_defaults_to_ssh_and_port_to_22() {
    let s = session("bare", &[("HostName", json!("h.example.com"))]);
    let (kind, settings) = settings(&s);
    assert_eq!(kind, "ssh");
    assert_eq!(settings["port"], json!(22));
    assert_eq!(settings["username"], json!(""));
    assert_eq!(settings["authMethod"], json!("password"));
    assert_eq!(map_session(&s, &[]).target, "h.example.com");
}

#[test]
fn user_in_host_name_is_used_only_without_user_name() {
    let embedded = session("a", &[("HostName", json!("root@192.0.2.1"))]);
    let (_, settings_a) = settings(&embedded);
    assert_eq!(settings_a["host"], json!("192.0.2.1"));
    assert_eq!(settings_a["username"], json!("root"));

    let both = session(
        "b",
        &[
            ("HostName", json!("root@192.0.2.1")),
            ("UserName", json!("admin")),
        ],
    );
    let (_, settings_b) = settings(&both);
    assert_eq!(settings_b["host"], json!("192.0.2.1"));
    assert_eq!(settings_b["username"], json!("admin"));
}

#[test]
fn invalid_port_falls_back_with_a_note() {
    let s = session(
        "p",
        &[("HostName", json!("h")), ("PortNumber", json!(70000))],
    );
    let mapped = map_session(&s, &[]);
    assert_eq!(settings(&s).1["port"], json!(22));
    assert_eq!(mapped.notes, ["Invalid port 70000; using 22."]);
}

#[test]
fn session_without_host_is_skipped() {
    let s = session(
        "empty",
        &[("Protocol", json!("ssh")), ("HostName", json!(" "))],
    );
    assert_eq!(skip_reason(&s), "No host is set.");
}

#[test]
fn socks_and_http_proxies_map_without_the_password() {
    for (method, kind, default_port) in
        [(1, "socks4", 1080), (2, "socks5", 1080), (3, "http", 8080)]
    {
        let s = session(
            "p",
            &[
                ("HostName", json!("h")),
                ("ProxyMethod", json!(method)),
                ("ProxyHost", json!("proxy.example.com")),
                ("ProxyUsername", json!("bob")),
                ("ProxyPassword", json!("secret")),
            ],
        );
        let (_, settings) = settings(&s);
        assert_eq!(settings["proxyType"], json!(kind));
        assert_eq!(settings["proxyHost"], json!("proxy.example.com"));
        assert_eq!(settings["proxyPort"], json!(default_port));
        assert_eq!(settings["proxyUsername"], json!("bob"));
        assert!(
            !settings.to_string().contains("secret"),
            "the proxy password must never be imported: {settings}"
        );
    }
}

#[test]
fn proxy_without_host_is_a_note() {
    let s = session("p", &[("HostName", json!("h")), ("ProxyMethod", json!(2))]);
    let mapped = map_session(&s, &[]);
    assert_eq!(
        mapped.notes,
        ["The proxy has no host and was not imported."]
    );
    assert!(settings(&s).1.get("proxyType").is_none());
}

#[test]
fn unsupported_proxies_are_notes() {
    for (method, kind) in [
        (4, "Telnet proxy"),
        (5, "local proxy command"),
        (7, "SSH proxy command"),
    ] {
        let s = session(
            "p",
            &[
                ("HostName", json!("h")),
                ("ProxyMethod", json!(method)),
                ("ProxyHost", json!("gw")),
                ("ProxyPort", json!(23)),
            ],
        );
        let mapped = map_session(&s, &[]);
        assert_eq!(mapped.notes.len(), 1, "{:?}", mapped.notes);
        assert!(
            mapped.notes[0].starts_with(&format!("The {kind} gw:23 was not imported")),
            "{:?}",
            mapped.notes
        );
        assert!(settings(&s).1.get("proxyType").is_none());
    }
}

#[test]
fn ssh_proxy_naming_a_saved_session_becomes_its_jump_host() {
    let bastion = session(
        "bastion",
        &[
            ("HostName", json!("bastion.example.com")),
            ("PortNumber", json!(2200)),
            ("UserName", json!("jump")),
            ("PublicKeyFile", json!(r"C:\k\jump.ppk")),
        ],
    );
    let db = session(
        "db",
        &[
            ("HostName", json!("10.0.0.5")),
            ("ProxyMethod", json!(6)),
            ("ProxyHost", json!("bastion")),
            ("ProxyPort", json!(22)),
        ],
    );
    let all = [bastion, db.clone()];
    let Outcome::Import { settings, .. } = map_session(&db, &all).outcome else {
        panic!("db imports");
    };
    assert_eq!(
        settings["proxyJump"],
        json!([{
            "host": "bastion.example.com",
            "port": 2200,
            "username": "jump",
            "authMethod": "key",
            "keyPath": r"C:\k\jump.ppk",
        }])
    );
}

#[test]
fn ssh_proxy_host_becomes_a_jump_host() {
    let s = session(
        "db",
        &[
            ("HostName", json!("10.0.0.5")),
            ("ProxyMethod", json!(6)),
            ("ProxyHost", json!("ops@gw.example.com")),
            ("ProxyPort", json!(2022)),
        ],
    );
    assert_eq!(
        settings(&s).1["proxyJump"],
        json!([{
            "host": "gw.example.com",
            "port": 2022,
            "username": "ops",
            "authMethod": "password",
        }])
    );
}

#[test]
fn remote_command_and_port_forwardings_are_notes() {
    let s = session(
        "n",
        &[
            ("HostName", json!("h")),
            ("RemoteCommand", json!("tmux attach")),
            ("PortForwardings", json!("L8080=localhost:80")),
        ],
    );
    let notes = map_session(&s, &[]).notes;
    assert_eq!(notes.len(), 2, "{notes:?}");
    assert!(notes[0].contains("tmux attach"));
    assert!(notes[1].starts_with("Port forwardings were not imported"));
}

#[test]
fn telnet_maps_host_and_port() {
    let s = session(
        "switch",
        &[
            ("Protocol", json!("telnet")),
            ("HostName", json!("switch.example.com")),
            ("PortNumber", json!(2323)),
        ],
    );
    let mapped = map_session(&s, &[]);
    assert_eq!(mapped.session_type, "Telnet");
    assert_eq!(mapped.target, "switch.example.com:2323");
    assert_eq!(
        settings(&s),
        (
            "telnet",
            json!({"host": "switch.example.com", "port": 2323})
        )
    );
}

#[test]
fn telnet_proxy_is_a_note() {
    let s = session(
        "t",
        &[
            ("Protocol", json!("telnet")),
            ("HostName", json!("h")),
            ("ProxyMethod", json!(2)),
            ("ProxyHost", json!("p")),
        ],
    );
    assert_eq!(
        map_session(&s, &[]).notes,
        ["The SOCKS5 proxy p was not imported: termiHub's Telnet connections do not use a proxy."]
    );
}

#[test]
fn serial_maps_line_and_framing() {
    let s = session(
        "console",
        &[
            ("Protocol", json!("serial")),
            ("SerialLine", json!("COM3")),
            ("SerialSpeed", json!(115200)),
            ("SerialDataBits", json!(7)),
            ("SerialStopHalfbits", json!(4)),
            ("SerialParity", json!(2)),
            ("SerialFlowControl", json!(2)),
        ],
    );
    let mapped = map_session(&s, &[]);
    assert_eq!(mapped.session_type, "Serial");
    assert_eq!(mapped.target, "COM3 @ 115200");
    assert!(mapped.notes.is_empty(), "{:?}", mapped.notes);
    assert_eq!(
        settings(&s),
        (
            "serial",
            json!({
                "port": "COM3",
                "baudRate": "115200",
                "dataBits": "7",
                "stopBits": "2",
                "parity": "even",
                "flowControl": "hardware",
            })
        )
    );
}

#[test]
fn serial_defaults_match_putty() {
    let s = session(
        "console",
        &[
            ("Protocol", json!("serial")),
            ("SerialLine", json!("/dev/ttyUSB0")),
        ],
    );
    let (_, settings) = settings(&s);
    assert_eq!(settings["baudRate"], json!("9600"));
    assert_eq!(settings["dataBits"], json!("8"));
    assert_eq!(settings["stopBits"], json!("1"));
    assert_eq!(settings["parity"], json!("none"));
    assert_eq!(settings["flowControl"], json!("software"));
}

#[test]
fn serial_unsupported_framing_is_noted() {
    let s = session(
        "console",
        &[
            ("Protocol", json!("serial")),
            ("SerialLine", json!("COM1")),
            ("SerialSpeed", json!(1)),
            ("SerialDataBits", json!(9)),
            ("SerialStopHalfbits", json!(3)),
            ("SerialParity", json!(3)),
            ("SerialFlowControl", json!(3)),
        ],
    );
    let mapped = map_session(&s, &[]);
    assert_eq!(mapped.notes.len(), 5, "{:?}", mapped.notes);
    let (_, settings) = settings(&s);
    assert_eq!(settings["baudRate"], json!("9600"));
    assert_eq!(settings["flowControl"], json!("none"));
}

#[test]
fn serial_without_line_is_skipped() {
    let s = session("c", &[("Protocol", json!("serial"))]);
    assert_eq!(skip_reason(&s), "No serial line is set.");
}

#[test]
fn unsupported_protocols_are_skipped_with_a_reason() {
    for (protocol, reason) in [
        ("raw", "termiHub has no Raw connection type."),
        ("rlogin", "termiHub has no Rlogin connection type."),
        ("supdup", "termiHub has no SUPDUP connection type."),
        ("pigeon", "Unknown PuTTY protocol \"pigeon\"."),
    ] {
        let s = session(
            "x",
            &[("Protocol", json!(protocol)), ("HostName", json!("h"))],
        );
        assert_eq!(skip_reason(&s), reason);
    }
    let bare = session(
        "x",
        &[
            ("Protocol", json!("ssh-connection")),
            ("HostName", json!("h")),
        ],
    );
    assert!(skip_reason(&bare).contains("bare ssh-connection"));
}

#[test]
fn preview_keys_rows_and_never_sets_folders() {
    let source = PuttySource {
        sessions: vec![
            session("one", &[("HostName", json!("a"))]),
            session(
                "two",
                &[("Protocol", json!("raw")), ("HostName", json!("b"))],
            ),
        ],
        host_keys: Vec::new(),
    };
    let preview = preview_source(&source, "x.reg", false, &NothingTrusted);
    assert_eq!(preview.source, "x.reg");
    assert!(!preview.from_registry);
    let rows: Vec<_> = preview
        .sessions
        .iter()
        .map(|s| {
            (
                s.key.as_str(),
                s.name.as_str(),
                s.connection_type.as_deref(),
                s.skip_reason.is_some(),
                s.folder_path.len(),
            )
        })
        .collect();
    assert_eq!(
        rows,
        [
            ("putty-0", "one", Some("ssh"), false, 0),
            ("putty-1", "two", None, true, 0)
        ]
    );
}

/// A key file from the old computer is flagged on the preview row (#7196);
/// the session stays importable.
#[test]
fn preview_flags_a_key_file_that_is_not_on_this_computer() {
    use crate::commands::import_local_paths::{annotate_missing_local, SystemProbe};
    let source = PuttySource {
        sessions: vec![session(
            "bastion",
            &[
                ("Protocol", json!("ssh")),
                ("HostName", json!("bastion.example.com")),
                ("PublicKeyFile", json!(r"C:\Users\me\.ssh\id.ppk")),
            ],
        )],
        host_keys: Vec::new(),
    };
    let mut preview = preview_source(&source, "x.reg", false, &NothingTrusted);
    annotate_missing_local(&mut preview.sessions, &SystemProbe::default());
    let row = &preview.sessions[0];
    assert_eq!(row.connection_type.as_deref(), Some("ssh"));
    assert_eq!(row.missing_local.len(), 1);
    assert_eq!(row.missing_local[0].kind, "keyFile");
    assert_eq!(row.missing_local[0].path, r"C:\Users\me\.ssh\id.ppk");
}

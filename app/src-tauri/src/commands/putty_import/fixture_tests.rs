//! The committed PuTTY `.reg` fixture (`tests/fixtures/putty/`) parses into the
//! expected preview: sessions, skip reasons, escaped names, proxies and host
//! keys (#6583).

use serde_json::json;

use super::preview_source;
use super::reg_file::{decode, parse_reg};
use super::PuttyImportPreview;
use crate::commands::mobaxterm_import::trusted_hosts::NothingTrusted;

const REG: &str = include_str!("../../../../../tests/fixtures/putty/putty-sessions.reg");

fn preview() -> PuttyImportPreview {
    let source = parse_reg(&decode(REG.as_bytes())).expect("fixture parses");
    preview_source(&source, "putty-sessions.reg", false, &NothingTrusted)
}

#[test]
fn fixture_previews_every_saved_session() {
    let rows: Vec<_> = preview()
        .sessions
        .iter()
        .map(|s| {
            (
                s.name.clone(),
                s.session_type.clone(),
                s.target.clone(),
                s.connection_type.clone(),
            )
        })
        .collect();
    let expected: Vec<(String, String, String, Option<String>)> = [
        ("bastion", "SSH", "jump@bastion.example.com", Some("ssh")),
        ("Café router", "SSH", "admin@192.0.2.10:2222", Some("ssh")),
        ("db via bastion", "SSH", "dba@10.0.0.5", Some("ssh")),
        ("Lab switch", "Telnet", "switch.example.com", Some("telnet")),
        ("legacy raw", "Raw", "198.51.100.7", None),
        ("serial console", "Serial", "COM3 @ 115200", Some("serial")),
        ("web via socks", "SSH", "deploy@203.0.113.5", Some("ssh")),
    ]
    .into_iter()
    .map(|(n, t, target, c)| (n.into(), t.into(), target.into(), c.map(String::from)))
    .collect();
    assert_eq!(rows, expected);
}

#[test]
fn fixture_maps_keys_jump_hosts_and_proxies() {
    let preview = preview();
    let by_name = |name: &str| {
        preview
            .sessions
            .iter()
            .find(|s| s.name == name)
            .unwrap_or_else(|| panic!("{name} in preview"))
    };
    assert_eq!(
        by_name("bastion").settings,
        Some(json!({
            "host": "bastion.example.com",
            "port": 22,
            "username": "jump",
            "authMethod": "key",
            "keyPath": r"C:\Users\demo\.ssh\jump.ppk",
        }))
    );
    let db = by_name("db via bastion")
        .settings
        .clone()
        .unwrap_or_default();
    assert_eq!(db["proxyJump"][0]["host"], json!("bastion.example.com"));
    assert_eq!(
        db["proxyJump"][0]["keyPath"],
        json!(r"C:\Users\demo\.ssh\jump.ppk")
    );

    let web = by_name("web via socks");
    let settings = web.settings.clone().unwrap_or_default();
    assert_eq!(settings["proxyType"], json!("socks5"));
    assert_eq!(settings["proxyHost"], json!("proxy.example.com"));
    assert_eq!(settings["proxyPort"], json!(1080));
    assert_eq!(settings["proxyUsername"], json!("bob"));
    assert!(!settings.to_string().contains("not-imported"));
    assert_eq!(web.notes.len(), 2, "{:?}", web.notes);

    assert_eq!(
        by_name("legacy raw").skip_reason.as_deref(),
        Some("termiHub has no Raw connection type.")
    );
}

#[test]
fn fixture_lists_host_keys_with_invalid_ones_skipped() {
    let keys: Vec<_> = preview()
        .host_keys
        .iter()
        .map(|k| (k.id.clone(), k.status.clone(), k.fingerprint.clone()))
        .collect();
    assert_eq!(
        keys,
        [
            (
                "ssh-ed25519@22:203.0.113.5".to_string(),
                "new".to_string(),
                Some("SHA256:D0k/zRUCvz3ysFQzAG0q7hQl2n/TE2fiVuLyLO5vJFw".to_string())
            ),
            (
                "ecdsa-sha2-nistp256@2222:192.0.2.10".to_string(),
                "new".to_string(),
                Some("SHA256:GflqyLiIanR7ITcazOlFTzInWEazQAiEfYjhieBmBlw".to_string())
            ),
            (
                "dss@22:198.51.100.9".to_string(),
                "invalid".to_string(),
                None
            ),
        ]
    );
}

#[test]
fn fixture_host_keys_import_only_the_selected_ones() {
    use super::import_host_keys_from_raw;
    use crate::commands::mobaxterm_import::trusted_hosts::StoreTrust;
    use crate::commands::mobaxterm_import::HostKeySelection;
    use crate::session::ssh_trust_store::{SshTrustStore, TrustLookup};
    use termihub_core::backends::ssh::host_key::KnownHostsStatus;

    fn system_unknown(_: &str, _: u16, _: &russh::keys::ssh_key::PublicKey) -> KnownHostsStatus {
        KnownHostsStatus::Unknown
    }

    const ED25519_FP: &str = "SHA256:D0k/zRUCvz3ysFQzAG0q7hQl2n/TE2fiVuLyLO5vJFw";
    let source = parse_reg(&decode(REG.as_bytes())).expect("fixture parses");
    let store = SshTrustStore::in_memory();
    let trust = StoreTrust::with_system(&store, system_unknown);
    let selections = [
        HostKeySelection {
            id: "ssh-ed25519@22:203.0.113.5".into(),
            fingerprint: ED25519_FP.into(),
        },
        HostKeySelection {
            id: "dss@22:198.51.100.9".into(),
            fingerprint: "SHA256:x".into(),
        },
    ];
    let result = import_host_keys_from_raw(source.host_keys, &selections, &store, &trust);
    assert_eq!(result.imported, 1);
    assert_eq!(result.skipped.len(), 1, "{:?}", result.skipped);
    assert_eq!(
        store.lookup("203.0.113.5:22", ED25519_FP),
        TrustLookup::Trusted
    );
    // The unselected ECDSA key stays untrusted.
    assert_eq!(
        store.lookup(
            "192.0.2.10:2222",
            "SHA256:GflqyLiIanR7ITcazOlFTzInWEazQAiEfYjhieBmBlw"
        ),
        TrustLookup::Unknown
    );
}

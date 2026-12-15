//! Tests for the `.reg` export parser and PuTTY's session-name escaping
//! (#6583). Every value is synthetic.

use super::reg_file::{decode, parse_reg};
use super::source::{unescape_session_name, RawPuttySession, RegValue};

const HEADER: &str = "Windows Registry Editor Version 5.00\r\n\r\n";
const SESSIONS: &str = r"HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions";

fn reg(body: &str) -> String {
    format!("{HEADER}{body}")
}

fn only_session(text: &str) -> RawPuttySession {
    let source = parse_reg(text).expect("parses");
    assert_eq!(source.sessions.len(), 1, "{:?}", source.sessions);
    source.sessions.into_iter().next().unwrap_or_default()
}

#[test]
fn unescapes_putty_percent_encoding() {
    assert_eq!(unescape_session_name("My%20server"), "My server");
    assert_eq!(unescape_session_name("%2Ehidden"), ".hidden");
    assert_eq!(unescape_session_name("50%25%20off"), "50% off");
    assert_eq!(unescape_session_name("a%5Cb%2A%3F"), r"a\b*?");
    assert_eq!(unescape_session_name("plain-name_1"), "plain-name_1");
}

#[test]
fn unescape_keeps_a_stray_percent() {
    assert_eq!(unescape_session_name("100%"), "100%");
    assert_eq!(unescape_session_name("50%zz"), "50%zz");
    assert_eq!(unescape_session_name("x%4"), "x%4");
}

#[test]
fn unescape_reads_utf8_and_falls_back_to_windows_1252() {
    assert_eq!(unescape_session_name("Caf%C3%A9"), "Café");
    // PuTTY writes the ANSI code page's bytes; é is 0xE9 in Windows-1252.
    assert_eq!(unescape_session_name("Caf%E9"), "Café");
}

#[test]
fn rejects_a_file_that_is_not_a_registry_export() {
    assert!(parse_reg("[Bookmarks]\nSubRep=\n").is_err());
    assert!(parse_reg("").is_err());
}

#[test]
fn accepts_regedit4_header_and_empty_export() {
    let source = parse_reg("REGEDIT4\n\n").expect("parses");
    assert!(source.sessions.is_empty());
    assert!(source.host_keys.is_empty());
}

#[test]
fn reads_strings_dwords_and_escapes() {
    let session = only_session(&reg(&format!(
        "[{SESSIONS}\\My%20server]\r\n\
         \"HostName\"=\"server.example.com\"\r\n\
         \"PortNumber\"=dword:000008ae\r\n\
         \"PublicKeyFile\"=\"C:\\\\Users\\\\me\\\\key \\\"one\\\".ppk\"\r\n"
    )));
    assert_eq!(session.name, "My server");
    assert_eq!(
        session.str("HostName").as_deref(),
        Some("server.example.com")
    );
    assert_eq!(session.dword("PortNumber"), Some(2222));
    assert_eq!(
        session.str("PublicKeyFile").as_deref(),
        Some(r#"C:\Users\me\key "one".ppk"#)
    );
}

#[test]
fn value_names_are_case_insensitive() {
    let session = only_session(&reg(&format!(
        "[{SESSIONS}\\s]\n\"hostname\"=\"h.example.com\"\n\"PORTNUMBER\"=dword:00000017\n"
    )));
    assert_eq!(session.str("HostName").as_deref(), Some("h.example.com"));
    assert_eq!(session.dword("PortNumber"), Some(23));
}

#[test]
fn key_paths_match_any_hive_and_case() {
    let text = reg(
        "[HKEY_USERS\\S-1-5-21-1\\SOFTWARE\\simontatham\\putty\\SESSIONS\\other%20user]\n\
         \"HostName\"=\"h\"\n",
    );
    assert_eq!(only_session(&text).name, "other user");
}

#[test]
fn ignores_other_keys_deletions_and_unsupported_types() {
    let text = reg(&format!(
        "[HKEY_CURRENT_USER\\Software\\Other\\Sessions\\x]\n\"HostName\"=\"no\"\n\
         [{SESSIONS}]\n\"Stray\"=\"value\"\n\
         [{SESSIONS}\\s\\nested]\n\"HostName\"=\"no\"\n\
         [-{SESSIONS}\\gone]\n\"HostName\"=\"no\"\n\
         [{SESSIONS}\\s]\n\
         ; a comment\n\
         \"HostName\"=\"yes.example.com\"\n\
         \"Deleted\"=-\n\
         \"Binary\"=hex:01,02\n\
         \"Multi\"=hex(7):41,00,00,00\n\
         \"BadDword\"=dword:xyz\n"
    ));
    let session = only_session(&text);
    assert_eq!(session.str("HostName").as_deref(), Some("yes.example.com"));
    assert_eq!(session.str("Deleted"), None);
    assert_eq!(session.str("Binary"), None);
    assert_eq!(session.dword("BadDword"), None);
}

#[test]
fn reads_expandable_strings_over_continued_lines() {
    // "C:\k.ppk" as UTF-16LE, split over lines the way regedit wraps it.
    let text = reg(&format!(
        "[{SESSIONS}\\s]\n\
         \"PublicKeyFile\"=hex(2):43,00,3a,00,5c,00,\\\n  6b,00,2e,00,70,00,70,00,\\\n  6b,00,00,00\n\
         \"HostName\"=\"h\"\n"
    ));
    let session = only_session(&text);
    assert_eq!(session.str("PublicKeyFile").as_deref(), Some(r"C:\k.ppk"));
    assert_eq!(session.str("HostName").as_deref(), Some("h"));
}

#[test]
fn drops_putty_default_settings() {
    let source = parse_reg(&reg(&format!(
        "[{SESSIONS}\\Default%20Settings]\n\"HostName\"=\"\"\n[{SESSIONS}\\real]\n\"HostName\"=\"h\"\n"
    )))
    .expect("parses");
    let names: Vec<_> = source.sessions.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["real"]);
}

#[test]
fn keeps_session_order_and_merges_a_repeated_key() {
    let source = parse_reg(&reg(&format!(
        "[{SESSIONS}\\b]\n\"HostName\"=\"one\"\n[{SESSIONS}\\a]\n\"HostName\"=\"two\"\n\
         [{SESSIONS}\\b]\n\"UserName\"=\"u\"\n"
    )))
    .expect("parses");
    let names: Vec<_> = source.sessions.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["b", "a"]);
    assert_eq!(source.sessions[0].str("UserName").as_deref(), Some("u"));
    assert_eq!(source.sessions[0].str("HostName").as_deref(), Some("one"));
}

#[test]
fn reads_host_keys() {
    let source = parse_reg(&reg(
        "[HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\SshHostKeys]\n\
         \"ssh-ed25519@22:h.example.com\"=\" 0x1,0x2 \"\n\
         \"rsa2@2222:192.0.2.7\"=\"0x3,0x4\"\n\
         \"ignored-number\"=dword:00000001\n\
         @=\"default value ignored\"\n",
    ))
    .expect("parses");
    let keys: Vec<_> = source
        .host_keys
        .iter()
        .map(|k| (k.id.as_str(), k.value.as_str()))
        .collect();
    assert_eq!(
        keys,
        [
            ("ssh-ed25519@22:h.example.com", "0x1,0x2"),
            ("rsa2@2222:192.0.2.7", "0x3,0x4")
        ]
    );
}

#[test]
fn numeric_strings_count_as_dwords() {
    let mut s = RawPuttySession::new("x");
    s.insert("PortNumber", RegValue::Str(" 2200 ".into()));
    assert_eq!(s.dword("PortNumber"), Some(2200));
    s.insert("HostName", RegValue::Dword(1));
    assert_eq!(s.str("HostName"), None);
}

/// Encode `text` as Registry Editor writes a 5.00 export: UTF-16LE with a BOM.
fn utf16le(text: &str) -> Vec<u8> {
    let mut out = vec![0xFF, 0xFE];
    for unit in text.encode_utf16() {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    out
}

#[test]
fn decodes_utf16_utf8_and_windows_1252() {
    let text = reg(&format!(
        "[{SESSIONS}\\Caf%C3%A9]\r\n\"HostName\"=\"hé\"\r\n"
    ));
    assert_eq!(decode(&utf16le(&text)), text);
    // UTF-16LE without a byte-order mark.
    assert_eq!(decode(&utf16le(&text)[2..]), text);
    let mut bom = b"\xEF\xBB\xBF".to_vec();
    bom.extend_from_slice(text.as_bytes());
    assert_eq!(decode(&bom), text);
    assert_eq!(
        decode(b"REGEDIT4\r\n\"a\"=\"caf\xE9\"\r\n"),
        "REGEDIT4\r\n\"a\"=\"café\"\r\n"
    );

    let session = only_session(&decode(&utf16le(&text)));
    assert_eq!(session.name, "Café");
    assert_eq!(session.str("HostName").as_deref(), Some("hé"));
}

//! Parser for a PuTTY `.reg` export (#6583).
//!
//! `regedit /e putty.reg HKEY_CURRENT_USER\Software\SimonTatham\PuTTY` (or
//! Registry Editor's *Export*) writes PuTTY's saved sessions and host-key cache
//! as a text file. Parsing it lets a user migrate from another machine or OS,
//! and lets the session mapping be tested on every OS with fixture files.
//!
//! The format:
//!
//! ```text
//! Windows Registry Editor Version 5.00
//!
//! [HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\My%20server]
//! "HostName"="server.example.com"
//! "PortNumber"=dword:00000016
//! "PublicKeyFile"="C:\\Users\\me\\.ssh\\id.ppk"
//!
//! [HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\SshHostKeys]
//! "ssh-ed25519@22:server.example.com"="0x…,0x…"
//! ```
//!
//! - The header is `Windows Registry Editor Version 5.00` (UTF-16LE with a
//!   byte-order mark, as Registry Editor writes it) or `REGEDIT4` (ANSI).
//! - String data escapes `\` and `"` with a backslash; `dword:` is eight hex
//!   digits; `hex(2):` is an expandable string as comma-separated bytes, which
//!   may continue over several lines ending in `\`.
//! - `[-key]` and `"name"=-` are deletions, which an export never contains;
//!   they are ignored, as is every other value type (`hex:`, `hex(7):`, …) —
//!   PuTTY stores only strings and numbers.
//!
//! Only keys below `…\Software\SimonTatham\PuTTY\` are read, under any hive, so
//! an export taken from `HKEY_USERS\<SID>` works too. Everything else in the
//! file is ignored.

use std::collections::HashMap;

use crate::commands::mobaxterm_import::hostkeys::RawHostKey;

use super::source::{unescape_session_name, PuttySource, RawPuttySession, RegValue};

/// The headers a `.reg` file starts with.
const HEADERS: [&str; 2] = ["Windows Registry Editor Version 5.00", "REGEDIT4"];

/// Decode the raw bytes of a `.reg` file: UTF-16 (by byte-order mark, or a
/// zero second byte), else UTF-8, else Windows-1252.
pub fn decode(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(b"\xFF\xFE") {
        return encoding_rs::UTF_16LE
            .decode_without_bom_handling(rest)
            .0
            .into_owned();
    }
    if let Some(rest) = bytes.strip_prefix(b"\xFE\xFF") {
        return encoding_rs::UTF_16BE
            .decode_without_bom_handling(rest)
            .0
            .into_owned();
    }
    if bytes.len() >= 2 && bytes[0] != 0 && bytes[1] == 0 {
        return encoding_rs::UTF_16LE
            .decode_without_bom_handling(bytes)
            .0
            .into_owned();
    }
    let without_bom = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    match std::str::from_utf8(without_bom) {
        Ok(text) => text.to_string(),
        Err(_) => encoding_rs::WINDOWS_1252
            .decode_without_bom_handling(bytes)
            .0
            .into_owned(),
    }
}

/// Where a `[key]` section points within PuTTY's settings.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Section {
    /// `…\PuTTY\Sessions\<escaped name>`.
    Session(String),
    /// `…\PuTTY\SshHostKeys`.
    HostKeys,
    /// Anything else (other programs, PuTTY's `Jumplist`, deletions).
    Other,
}

/// Classify a key path. Matching is case-insensitive, like the registry.
fn classify(path: &str) -> Section {
    const MARKER: &str = r"\software\simontatham\putty\";
    let lower = path.to_ascii_lowercase();
    let Some(at) = lower.find(MARKER) else {
        return Section::Other;
    };
    // `to_ascii_lowercase` keeps byte offsets, so `at` indexes `path` too.
    let rest = &path[at + MARKER.len()..];
    if rest.eq_ignore_ascii_case("SshHostKeys") {
        return Section::HostKeys;
    }
    match rest.split_once('\\') {
        Some((sessions, name))
            if sessions.eq_ignore_ascii_case("Sessions")
                && !name.is_empty()
                && !name.contains('\\') =>
        {
            Section::Session(name.to_string())
        }
        _ => Section::Other,
    }
}

/// Join lines continued with a trailing `\` (long `hex` values). A string
/// value never ends a line with a bare `\`: its own backslashes are doubled and
/// it ends with `"`.
fn logical_lines(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current: Option<String> = None;
    for raw in text.lines() {
        let line = raw.trim_end_matches('\r');
        let piece = match &current {
            Some(_) => line.trim_start(),
            None => line,
        };
        let trimmed_end = piece.trim_end();
        let (body, continues) = match trimmed_end.strip_suffix('\\') {
            Some(body) if is_hex_data(current.as_deref().unwrap_or(""), body) => (body, true),
            _ => (piece, false),
        };
        let joined = match current.take() {
            Some(mut prefix) => {
                prefix.push_str(body);
                prefix
            }
            None => body.to_string(),
        };
        if continues {
            current = Some(joined);
        } else {
            out.push(joined);
        }
    }
    if let Some(rest) = current {
        out.push(rest);
    }
    out
}

/// Whether a line (with any continued prefix) is a `hex` value, the only kind
/// that continues over lines.
fn is_hex_data(prefix: &str, body: &str) -> bool {
    let line = format!("{prefix}{body}");
    match split_value_line(&line) {
        Some((_, data)) => data.trim_start().to_ascii_lowercase().starts_with("hex"),
        None => false,
    }
}

/// Read a `"…"` string with `\\` and `\"` escapes from the start of `s`.
/// Returns the decoded string and the rest after the closing quote.
fn quoted(s: &str) -> Option<(String, &str)> {
    let mut chars = s.strip_prefix('"')?.char_indices();
    let body_start = 1;
    let mut out = String::new();
    while let Some((i, c)) = chars.next() {
        match c {
            '"' => return Some((out, &s[body_start + i + 1..])),
            '\\' => match chars.next() {
                Some((_, next)) => out.push(next),
                None => return None,
            },
            other => out.push(other),
        }
    }
    None
}

/// Split `"name"=data` (or `@=data`) into the value name and the raw data.
fn split_value_line(line: &str) -> Option<(String, &str)> {
    let line = line.trim_start();
    let (name, rest) = if let Some(rest) = line.strip_prefix('@') {
        (String::new(), rest)
    } else {
        quoted(line)?
    };
    let data = rest.trim_start().strip_prefix('=')?;
    Some((name, data))
}

/// Decode the comma-separated bytes of a `hex(…):` value.
fn hex_bytes(list: &str) -> Option<Vec<u8>> {
    list.split(',')
        .map(str::trim)
        .filter(|b| !b.is_empty())
        .map(|b| u8::from_str_radix(b, 16).ok())
        .collect()
}

/// Parse the data part of a value line. `None` for deletions, unsupported
/// types and malformed data.
fn parse_data(data: &str) -> Option<RegValue> {
    let data = data.trim();
    if data.starts_with('"') {
        let (s, rest) = quoted(data)?;
        return rest.trim().is_empty().then_some(RegValue::Str(s));
    }
    let lower = data.to_ascii_lowercase();
    if let Some(hex) = lower.strip_prefix("dword:") {
        let hex = hex.trim();
        if hex.is_empty() || hex.len() > 8 {
            return None;
        }
        return u32::from_str_radix(hex, 16).ok().map(RegValue::Dword);
    }
    // REG_EXPAND_SZ: UTF-16LE in a 5.00 export, ANSI bytes in REGEDIT4.
    if let Some(list) = lower.strip_prefix("hex(2):") {
        let bytes = hex_bytes(list)?;
        let text = if bytes.len() >= 2 && bytes.len() % 2 == 0 && bytes[1] == 0 {
            encoding_rs::UTF_16LE
                .decode_without_bom_handling(&bytes)
                .0
                .into_owned()
        } else {
            String::from_utf8_lossy(&bytes).into_owned()
        };
        return Some(RegValue::Str(text.trim_end_matches('\0').to_string()));
    }
    None
}

/// Parse the decoded text of a `.reg` export into PuTTY's sessions and host
/// keys. Fails only when the text is not a registry export at all; a valid
/// export without any PuTTY data yields an empty source.
pub fn parse_reg(text: &str) -> Result<PuttySource, String> {
    let lines = logical_lines(text);
    let header = lines
        .iter()
        .map(|l| l.trim().trim_start_matches('\u{feff}'))
        .find(|l| !l.is_empty());
    if !header.is_some_and(|h| HEADERS.iter().any(|known| h.eq_ignore_ascii_case(known))) {
        return Err("This file is not a registry export (.reg).".to_string());
    }

    let mut order: Vec<String> = Vec::new();
    let mut sessions: HashMap<String, RawPuttySession> = HashMap::new();
    let mut host_keys: Vec<RawHostKey> = Vec::new();
    let mut section = Section::Other;

    for line in lines.iter().skip_while(|l| {
        let l = l.trim().trim_start_matches('\u{feff}');
        l.is_empty() || HEADERS.iter().any(|h| l.eq_ignore_ascii_case(h))
    }) {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with(';') {
            continue;
        }
        if let Some(path) = trimmed.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            section = if path.starts_with('-') {
                Section::Other
            } else {
                classify(path)
            };
            if let Section::Session(escaped) = &section {
                if !sessions.contains_key(escaped) {
                    order.push(escaped.clone());
                    sessions.insert(
                        escaped.clone(),
                        RawPuttySession::new(unescape_session_name(escaped)),
                    );
                }
            }
            continue;
        }
        let Some((name, data)) = split_value_line(trimmed) else {
            continue;
        };
        let Some(value) = parse_data(data) else {
            continue;
        };
        match &section {
            Section::Session(escaped) => {
                if let Some(session) = sessions.get_mut(escaped) {
                    session.insert(&name, value);
                }
            }
            Section::HostKeys => {
                if let (RegValue::Str(value), false) = (value, name.is_empty()) {
                    host_keys.push(RawHostKey {
                        id: name,
                        value: value.trim().to_string(),
                    });
                }
            }
            Section::Other => {}
        }
    }

    let mut source = PuttySource {
        host_keys,
        ..PuttySource::default()
    };
    for escaped in order {
        if let Some(session) = sessions.remove(&escaped) {
            source.push_session(session);
        }
    }
    Ok(source)
}

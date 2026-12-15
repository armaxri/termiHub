//! The PuTTY data both readers produce (#6583): saved sessions with their
//! settings, plus the `SshHostKeys` cache.
//!
//! PuTTY keeps both under `HKEY_CURRENT_USER\Software\SimonTatham\PuTTY` — one
//! sub-key per session below `Sessions`, and one value per accepted host key in
//! `SshHostKeys`. The Windows registry reader ([`registry`](super::registry))
//! and the cross-platform `.reg` export parser ([`reg_file`](super::reg_file))
//! both fill [`PuttySource`], so everything after reading (mapping, host-key
//! conversion, the preview) is the same code on every OS.

use std::collections::HashMap;

use crate::commands::mobaxterm_import::hostkeys::RawHostKey;

/// The registry key PuTTY stores its settings under, below the user's hive.
pub const PUTTY_KEY: &str = r"Software\SimonTatham\PuTTY";

/// The session PuTTY uses as the template for new sessions. It is not a saved
/// session and is never listed.
const DEFAULT_SETTINGS: &str = "Default Settings";

/// One registry value of a saved session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegValue {
    /// `REG_SZ` / `REG_EXPAND_SZ`.
    Str(String),
    /// `REG_DWORD`.
    Dword(u32),
}

/// One saved PuTTY session: its decoded name and its values.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RawPuttySession {
    /// The session name as PuTTY shows it (registry escaping undone).
    pub name: String,
    /// Values by lower-cased name: registry value names are case-insensitive.
    values: HashMap<String, RegValue>,
}

impl RawPuttySession {
    /// A session called `name` (already unescaped) with no values yet.
    pub fn new(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            values: HashMap::new(),
        }
    }

    /// Record value `name`; a later value of the same name replaces it.
    pub fn insert(&mut self, name: &str, value: RegValue) {
        self.values.insert(name.to_ascii_lowercase(), value);
    }

    /// A string value, trimmed; `None` when absent, empty or not a string.
    pub fn str(&self, name: &str) -> Option<String> {
        match self.values.get(&name.to_ascii_lowercase())? {
            RegValue::Str(s) => {
                let s = s.trim();
                (!s.is_empty()).then(|| s.to_string())
            }
            RegValue::Dword(_) => None,
        }
    }

    /// A `REG_DWORD` value; `None` when absent or not a number. A numeric
    /// string is accepted too, as some tools write PuTTY settings that way.
    pub fn dword(&self, name: &str) -> Option<u32> {
        match self.values.get(&name.to_ascii_lowercase())? {
            RegValue::Dword(n) => Some(*n),
            RegValue::Str(s) => s.trim().parse().ok(),
        }
    }
}

/// Everything read from one PuTTY source.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PuttySource {
    /// Saved sessions, in source order, without PuTTY's `Default Settings`.
    pub sessions: Vec<RawPuttySession>,
    /// The `SshHostKeys` cache: value name (`<keytype>@<port>:<host>`) and
    /// value, the same format MobaXterm's `[SSH_Hostkeys]` uses.
    pub host_keys: Vec<RawHostKey>,
}

impl PuttySource {
    /// Add a session unless it is PuTTY's `Default Settings` template.
    pub fn push_session(&mut self, session: RawPuttySession) {
        if session.name != DEFAULT_SETTINGS {
            self.sessions.push(session);
        }
    }
}

/// Undo PuTTY's registry-key escaping of a session name.
///
/// PuTTY writes a session name as a registry key with every space, `\`, `*`,
/// `?`, `%`, control character, non-ASCII byte and a leading `.` spelled as
/// `%XX` (upper-case hex), so `My server` is stored as `My%20server`. The
/// escaped bytes are the name in the Windows ANSI code page — UTF-8 when they
/// form valid UTF-8, otherwise read as Windows-1252. A `%` not followed by two
/// hex digits is kept as written.
pub fn unescape_session_name(escaped: &str) -> String {
    let bytes = escaped.as_bytes();
    let hex = |b: u8| (b as char).to_digit(16);
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                // Two hex digits always fit a byte.
                out.push((hi * 16 + lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    match String::from_utf8(out) {
        Ok(s) => s,
        Err(e) => {
            let (text, _) = encoding_rs::WINDOWS_1252.decode_without_bom_handling(e.as_bytes());
            text.into_owned()
        }
    }
}

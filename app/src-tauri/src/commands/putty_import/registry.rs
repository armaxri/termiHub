//! Read PuTTY's saved sessions and host-key cache from this computer's
//! registry (#6583). Windows only: PuTTY on other systems keeps its settings in
//! `~/.putty` files, which this importer does not read — a `.reg` export from
//! a Windows machine is the cross-platform path ([`reg_file`](super::reg_file)).
//!
//! Only `HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\*` and
//! `…\PuTTY\SshHostKeys` are opened, read-only. PuTTY stores no passwords;
//! a session's `ProxyPassword` value is read along with the rest but never
//! mapped onto anything.

use super::source::PuttySource;

/// Read PuTTY's settings from the current user's registry. `None` when PuTTY
/// has never saved anything here (no `Software\SimonTatham\PuTTY` key), and
/// always `None` off Windows.
#[cfg(windows)]
pub fn read_registry() -> Option<PuttySource> {
    use winreg::enums::{RegType, HKEY_CURRENT_USER, KEY_READ};
    use winreg::types::FromRegValue;
    use winreg::RegKey;

    use super::source::{unescape_session_name, RawPuttySession, RegValue};
    use crate::commands::mobaxterm_import::hostkeys::RawHostKey;

    /// A registry value as a [`RegValue`]; other types are skipped.
    fn convert(value: &winreg::RegValue) -> Option<RegValue> {
        match value.vtype {
            RegType::REG_SZ | RegType::REG_EXPAND_SZ => {
                String::from_reg_value(value).ok().map(RegValue::Str)
            }
            RegType::REG_DWORD => u32::from_reg_value(value).ok().map(RegValue::Dword),
            _ => None,
        }
    }

    let root = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(super::source::PUTTY_KEY, KEY_READ)
        .ok()?;
    let mut source = PuttySource::default();

    if let Ok(sessions) = root.open_subkey_with_flags("Sessions", KEY_READ) {
        for escaped in sessions.enum_keys().flatten() {
            let Ok(key) = sessions.open_subkey_with_flags(&escaped, KEY_READ) else {
                continue;
            };
            let mut session = RawPuttySession::new(unescape_session_name(&escaped));
            for (name, value) in key.enum_values().flatten() {
                if let Some(value) = convert(&value) {
                    session.insert(&name, value);
                }
            }
            source.push_session(session);
        }
    }

    if let Ok(keys) = root.open_subkey_with_flags("SshHostKeys", KEY_READ) {
        for (name, value) in keys.enum_values().flatten() {
            if let (false, Some(RegValue::Str(value))) = (name.is_empty(), convert(&value)) {
                source.host_keys.push(RawHostKey {
                    id: name,
                    value: value.trim().to_string(),
                });
            }
        }
    }
    Some(source)
}

/// PuTTY's registry exists only on Windows.
#[cfg(not(windows))]
pub fn read_registry() -> Option<PuttySource> {
    None
}

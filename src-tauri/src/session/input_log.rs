//! What `send_input` logs about the bytes it writes (#6361).
//!
//! The Windows nightly lost characters of a typed command line twice: Git
//! Bash over SSH ran `cho …` for `echo …`, and a restored pwsh showed only
//! `echo MW_RESTO`. The app log said "Sending input" and nothing more, so it
//! could not tell whether the app wrote the whole line or the shell lost part
//! of it. Every `send_input` now logs how many bytes it writes, at debug
//! level.
//!
//! The bytes themselves are typed keys, passwords included, and a user can
//! turn the file log up to debug in Settings. So the bytes are logged only
//! when the app runs under the system-test bridge, which types nothing secret
//! into its terminals; any other run logs the count alone. A build without
//! the `test-bridge` feature never logs them.

/// The most bytes [`describe_input`] shows; a longer write shows its head
/// and how many bytes follow.
pub const SHOWN_BYTES: usize = 200;

/// Whether this run logs the bytes of its input, not only their count: only
/// under the system-test bridge. Read once; the environment does not change.
#[cfg(feature = "test-bridge")]
pub fn input_bytes_logged() -> bool {
    static LOGGED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *LOGGED.get_or_init(crate::utils::test_bridge::is_test_bridge_enabled)
}

/// Whether this run logs the bytes of its input: never in a build without
/// the test bridge.
#[cfg(not(feature = "test-bridge"))]
pub fn input_bytes_logged() -> bool {
    false
}

/// The log text for one input write: the bytes, escaped like a Rust byte
/// string (`echo X\r`, `\x1b[A`), when `reveal` is set, else a placeholder
/// that never contains a typed byte.
pub fn describe_input(data: &[u8], reveal: bool) -> String {
    if !reveal {
        return "(hidden)".to_string();
    }
    let shown = &data[..data.len().min(SHOWN_BYTES)];
    let mut text = shown.escape_ascii().to_string();
    if data.len() > shown.len() {
        text.push_str(&format!("… (+{} bytes)", data.len() - shown.len()));
    }
    text
}

#[cfg(test)]
#[path = "input_log_tests.rs"]
mod tests;

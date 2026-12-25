//! Why a prompt-driven auto-login gave up (#8752).
//!
//! Telnet auto-login watches the server output for the login and password
//! prompts. When the device asks for the login again after the credentials
//! went out, or an expected prompt never appears, the session stays open and
//! usable by hand, but the user needs to know that termiHub stopped. A backend
//! reports that through
//! [`ConnectionType::auto_login_watch`](super::ConnectionType::auto_login_watch),
//! and the desktop shows it as a strip above the terminal.
//!
//! The report never carries the password: only the reason, the configured
//! prompt timeout and the last line the device printed before a timeout.

use serde::{Deserialize, Serialize};

/// Why auto-login stopped without signing in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum AutoLoginFailureReason {
    /// The device asked for the login (or the password) again after the
    /// credentials were sent: they were rejected. Auto-login does not retry,
    /// since that could lock the account.
    Rejected,
    /// No login prompt appeared within the prompt timeout.
    NoLoginPrompt,
    /// The username went out, but no password prompt appeared within the
    /// prompt timeout.
    NoPasswordPrompt,
}

/// An auto-login that stopped without signing in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AutoLoginFailure {
    /// Why auto-login stopped.
    pub reason: AutoLoginFailureReason,
    /// The configured wait for each prompt, in seconds.
    #[cfg_attr(test, ts(type = "number"))]
    pub timeout_secs: u64,
    /// The last line the device printed before a timeout, so the user can
    /// compare it with the configured prompt patterns. `None` for a rejected
    /// login and when the device printed nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub last_output: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_in_camel_case_and_omits_missing_output() {
        let failure = AutoLoginFailure {
            reason: AutoLoginFailureReason::NoPasswordPrompt,
            timeout_secs: 10,
            last_output: Some("Passcode:".into()),
        };
        let json = serde_json::to_value(&failure).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "reason": "noPasswordPrompt",
                "timeoutSecs": 10,
                "lastOutput": "Passcode:",
            })
        );
        let back: AutoLoginFailure = serde_json::from_value(json).unwrap();
        assert_eq!(back, failure);

        let rejected = AutoLoginFailure {
            reason: AutoLoginFailureReason::Rejected,
            timeout_secs: 10,
            last_output: None,
        };
        let json = serde_json::to_value(&rejected).unwrap();
        assert_eq!(json["reason"], "rejected");
        assert!(json.get("lastOutput").is_none(), "{json}");
    }
}

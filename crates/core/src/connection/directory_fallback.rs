//! A local shell that started outside its configured directory (#6757).
//!
//! When a local shell's starting directory is missing, core starts the shell
//! in home and writes a dim notice line into the terminal (#6749). The same
//! fact is reported here as a structured session fact, so the desktop can
//! show a dismissible strip with an **Edit connection** action instead of
//! leaving the user to read terminal text. A direct session reports it
//! through [`ConnectionType::directory_fallback`](super::ConnectionType::directory_fallback),
//! an agent-hosted one in the agent's `connection.create` result. A WSL shell
//! whose starting directory is missing inside the distribution reports it the
//! same way (#7000).

use serde::{Deserialize, Serialize};

/// The starting directory a local shell could not use, and where it started.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct DirectoryFallback {
    /// The configured starting directory, as expanded, which was not found.
    pub missing: String,
    /// Where the shell started instead (home), or `None` when home was not a
    /// directory either and the PTY layer chose.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub started_in: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_camel_case_and_omits_an_unknown_start() {
        let known = DirectoryFallback {
            missing: "/gone".into(),
            started_in: Some("/home/u".into()),
        };
        let json = serde_json::to_value(&known).unwrap();
        assert_eq!(json["missing"], "/gone");
        assert_eq!(json["startedIn"], "/home/u");

        let unknown = DirectoryFallback {
            missing: "/gone".into(),
            started_in: None,
        };
        let json = serde_json::to_value(&unknown).unwrap();
        assert!(json.get("startedIn").is_none(), "{json}");
        let back: DirectoryFallback = serde_json::from_value(json).unwrap();
        assert_eq!(back, unknown);
    }
}

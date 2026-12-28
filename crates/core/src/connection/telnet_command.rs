//! The telnet commands a telnet tab can send to its server (RFC 854): a break
//! (`IAC BRK`, #9546) and an "Are You There" (`IAC AYT`, #9570). One path
//! carries both, from the menu row through
//! [`ConnectionType::send_telnet_command`](super::ConnectionType::send_telnet_command)
//! and, for an agent-hosted session, `connection.telnetCommand`.

use serde::{Deserialize, Serialize};

/// A telnet command a session sends to its server.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum TelnetCommand {
    /// Break (`IAC BRK`): the NVT BREAK, which a console server sends on to
    /// its serial port as a line break.
    Break,
    /// Are You There (`IAC AYT`): asks the server to answer with some
    /// visible text (for example `[Yes]`) that it is still alive.
    AreYouThere,
}

impl TelnetCommand {
    /// The command's code, sent after `IAC` (RFC 854).
    pub fn code(self) -> u8 {
        match self {
            Self::Break => 243,
            Self::AreYouThere => 246,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_follow_rfc_854() {
        assert_eq!(TelnetCommand::Break.code(), 0xF3);
        assert_eq!(TelnetCommand::AreYouThere.code(), 0xF6);
    }

    #[test]
    fn serializes_camel_case() {
        assert_eq!(
            serde_json::to_value(TelnetCommand::AreYouThere).unwrap(),
            serde_json::json!("areYouThere")
        );
        assert_eq!(
            serde_json::from_value::<TelnetCommand>(serde_json::json!("break")).unwrap(),
            TelnetCommand::Break
        );
    }
}

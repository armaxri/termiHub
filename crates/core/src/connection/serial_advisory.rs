//! A non-fatal note about a serial port that just opened (#7497).
//!
//! Right after a USB serial adapter is plugged in, ModemManager opens the new
//! port to look for a modem. It runs as root, so termiHub's exclusive open does
//! not keep it out, and the bytes the device sends while it probes can reach it
//! instead of termiHub (#7440). The port opens fine; the first input after a
//! (re)connect may just get no answer. So the open reports this note, and the
//! desktop shows it on the tab instead of leaving the loss unexplained.
//!
//! A direct session reports it through
//! [`ConnectionType::serial_advisory`](super::ConnectionType::serial_advisory),
//! an agent-hosted one in the agent's `connection.create` result and in the
//! `reconnected` step of `connection.reconnect` after an in-place reopen. An
//! older agent sends neither, and the desktop shows nothing.

use serde::{Deserialize, Serialize};

/// A background service that may open the session's serial port and take the
/// first bytes the device sends after a (re)connect.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct SerialPortAdvisory {
    /// The serial port the session opened, e.g. `/dev/ttyUSB0`.
    pub port: String,
    /// The service that may open it, e.g. `ModemManager`.
    pub prober: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_in_camel_case() {
        let advisory = SerialPortAdvisory {
            port: "/dev/ttyUSB0".into(),
            prober: "ModemManager".into(),
        };
        let json = serde_json::to_value(&advisory).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "port": "/dev/ttyUSB0", "prober": "ModemManager" })
        );
        let back: SerialPortAdvisory = serde_json::from_value(json).unwrap();
        assert_eq!(back, advisory);
    }
}

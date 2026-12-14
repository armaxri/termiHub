//! Desktop glue for the serial auto-reconnect (#5390).
//!
//! A resilient serial tab reconnects through the same backend redrive as SSH
//! ([`crate::session_projection::redrive`]): the shared reconnect policy, the
//! shared countdown strip and the same Cancel. Two serial-specific steps sit
//! around it, both pure over a [`SerialPortProbe`] so tests never touch a real
//! device:
//!
//! - [`opened_serial_identity`] records the USB identity of the device a tab
//!   opened, kept with the retained request;
//! - [`gate_serial_reconnect`] runs before each redrive attempt and lets it
//!   open a port only when [`resolve_reconnect_port`] says the configured
//!   device is back. Anything else is a [`SerialDeviceWait`]: the loop waits
//!   for the device without counting the attempt (#7111);
//! - [`serial_device_ready`] is the cheap check the timer runs every
//!   [`DEVICE_PRESENCE_POLL_MS`](termihub_core::session::serial_reconnect::DEVICE_PRESENCE_POLL_MS)
//!   while the loop waits, so a replugged device is reopened within a second.
//!
//! Only a real open error on a present port fails an attempt, backs off and,
//! at the policy's limit, ends on the failure screen.
//!
//! Only **direct** serial tabs go through here. An agent-hosted serial session
//! lives on the agent, which reopens the port on its own host and reports each
//! step with `connection.reconnect` (#5396, `agent/src/daemon/serial_reopen.rs`).

use serde_json::Value;
use termihub_core::backends::serial::mark_reopen_after_drop;
use termihub_core::config::SerialConfig;
use termihub_core::session::serial_reconnect::{
    resolve_reconnect_port, ReconnectPortResolution, SerialDeviceIdentity, SerialPortProbe,
};

/// The connection type id of the serial backend.
const SERIAL_TYPE_ID: &str = "serial";

/// The configured port of a serial settings bag, with `${env:…}` expanded as
/// the backend does on connect. `None` when the bag is not a serial config.
fn configured_port(settings: &Value) -> Option<String> {
    let config: SerialConfig = serde_json::from_value(settings.clone()).ok()?;
    let port = config.expand().port;
    (!port.is_empty()).then_some(port)
}

/// Whether a request is a direct (not agent-hosted) serial connection.
fn is_direct_serial(type_id: &str, agent_id: Option<&str>) -> bool {
    type_id == SERIAL_TYPE_ID && agent_id.is_none()
}

/// The USB identity of the device a direct serial connection just opened, to
/// remember for its reconnect loop. `None` for any other request or when the
/// platform cannot read an identity.
pub(crate) fn opened_serial_identity(
    type_id: &str,
    agent_id: Option<&str>,
    settings: &Value,
    probe: &dyn SerialPortProbe,
) -> Option<SerialDeviceIdentity> {
    if !is_direct_serial(type_id, agent_id) {
        return None;
    }
    probe.identity(&configured_port(settings)?)
}

/// Why a reconnect attempt opened nothing: the configured device is not there
/// (or another device is on its name). The loop waits for it (#7111).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SerialDeviceWait {
    /// The configured port whose device the loop waits for.
    pub(crate) device: String,
    /// Why nothing was opened, for the reconnect strip.
    pub(crate) reason: String,
}

/// Decide whether a reconnect attempt may open a port (see the module docs).
///
/// Returns the settings to connect with: unchanged for any non-serial or
/// agent-hosted request; for a direct serial request, with `port` set to the
/// port the configured device now uses. `Err` says the device is not there:
/// the loop waits for it and does not count the attempt.
pub(crate) fn gate_serial_reconnect(
    type_id: &str,
    agent_id: Option<&str>,
    mut settings: Value,
    remembered: Option<&SerialDeviceIdentity>,
    probe: &dyn SerialPortProbe,
) -> Result<Value, SerialDeviceWait> {
    if !is_direct_serial(type_id, agent_id) {
        return Ok(settings);
    }
    let Some(configured) = configured_port(&settings) else {
        // Not a usable serial config: let the connect report the real error.
        return Ok(settings);
    };
    match resolve_reconnect_port(&configured, remembered, probe) {
        ReconnectPortResolution::Reopen { port } => {
            if port != configured {
                if let Some(map) = settings.as_object_mut() {
                    map.insert("port".to_string(), Value::String(port));
                }
            }
            // The backend flushes the reopened port's output queue before the
            // first write (#7509).
            mark_reopen_after_drop(&mut settings);
            Ok(settings)
        }
        other => Err(SerialDeviceWait {
            reason: other
                .waiting_reason(&configured)
                .unwrap_or_else(|| format!("Serial port {configured} is not available.")),
            device: configured,
        }),
    }
}

/// Whether a waiting reconnect may run its attempt now (#7111): `true` once
/// the configured device (or its followed rename) is back, and for every
/// request that waits for no device. Cheap: it checks the port list and the
/// device identity, and never opens anything.
pub(crate) fn serial_device_ready(
    type_id: &str,
    agent_id: Option<&str>,
    settings: &Value,
    remembered: Option<&SerialDeviceIdentity>,
    probe: &dyn SerialPortProbe,
) -> bool {
    if !is_direct_serial(type_id, agent_id) {
        return true;
    }
    let Some(configured) = configured_port(settings) else {
        return true;
    };
    resolve_reconnect_port(&configured, remembered, probe).is_reopen()
}

#[cfg(test)]
#[path = "serial_reconnect_tests.rs"]
mod tests;

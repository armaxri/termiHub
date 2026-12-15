//! Line control of an open serial port (#6753): send a BREAK, set DTR and
//! RTS, pulse DTR to reset a board, and switch the baud rate in place (#6931).
//!
//! The port sits behind the [`SerialLinePort`] seam, so the logic here (state
//! tracking, the hardware-flow-control lock on RTS, restoring a line after a
//! timed pulse) is tested without hardware. The serial backend implements the
//! seam for its real port and hands a [`SerialLineControl`] out through
//! [`ConnectionType::serial_line_control`](super::ConnectionType::serial_line_control).

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};

/// How long a BREAK lasts when the caller does not say (ms). Long enough for
/// Linux Magic SysRq and Cisco ROMMON, which want well over one character time.
pub const DEFAULT_BREAK_MS: u32 = 300;

/// How long "Pulse DTR" drops DTR when the caller does not say (ms): the usual
/// reset pulse for Arduino / ESP32-style auto-reset circuits.
pub const DEFAULT_DTR_PULSE_MS: u32 = 100;

/// The longest BREAK or DTR pulse accepted (ms). Anything longer is a mistake,
/// and the call holds the port's line control for the whole duration.
pub const MAX_LINE_PULSE_MS: u32 = 5_000;

/// One line-control action on a serial port.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SerialLineAction {
    /// Hold the TX line in the BREAK condition for `duration_ms`, then release it.
    #[serde(rename_all = "camelCase")]
    SendBreak {
        /// How long the BREAK lasts, 1 to [`MAX_LINE_PULSE_MS`].
        duration_ms: u32,
    },
    /// Raise (`on`) or drop the DTR line.
    SetDtr {
        /// The new DTR level.
        on: bool,
    },
    /// Raise (`on`) or drop the RTS line. Refused while hardware flow control
    /// drives RTS.
    SetRts {
        /// The new RTS level.
        on: bool,
    },
    /// Flip DTR for `duration_ms`, then put it back: resets a board whose
    /// reset is wired to DTR.
    #[serde(rename_all = "camelCase")]
    PulseDtr {
        /// How long DTR stays flipped, 1 to [`MAX_LINE_PULSE_MS`].
        duration_ms: u32,
    },
    /// Reconfigure the open port to `baud_rate` in place, without closing it
    /// (#6931). Only offered while [`SerialLineState::baud_rate`] is `Some`.
    #[serde(rename_all = "camelCase")]
    SetBaudRate {
        /// The new rate, at least 1.
        baud_rate: u32,
    },
}

/// The control lines' levels as termiHub last set them.
///
/// The OS raises DTR and RTS when it opens a port, so both start `true`.
/// No platform lets termiHub read an output line back, so this is the level
/// termiHub drove, not a measurement.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct SerialLineState {
    /// DTR level.
    pub dtr: bool,
    /// RTS level.
    pub rts: bool,
    /// Hardware (RTS/CTS) flow control drives RTS, so it cannot be set by hand.
    pub rts_flow_controlled: bool,
    /// The port's current baud rate, when it can be switched in place with
    /// [`SerialLineAction::SetBaudRate`] (#6931). `None` when the platform
    /// cannot reconfigure an open port, or the port is on an agent from
    /// before protocol 0.51.0 (which never sends the key).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub baud_rate: Option<u32>,
}

/// The modem-status input lines of an open port, read from the device
/// (#6770). Unlike [`SerialLineState`] this is a measurement: on an adapter
/// wired DTR→DSR and RTS→CTS, DSR and CTS follow the levels termiHub drove.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct SerialInputLines {
    /// Data Set Ready.
    pub dsr: bool,
    /// Clear To Send.
    pub cts: bool,
    /// Carrier Detect (DCD).
    pub cd: bool,
    /// Ring Indicator.
    pub ri: bool,
}

/// Why a line-control action failed.
#[derive(Debug, thiserror::Error)]
pub enum SerialLineError {
    /// RTS was set while hardware flow control drives it.
    #[error("RTS is driven by hardware flow control on this port")]
    RtsFlowControlled,
    /// A BREAK or pulse duration outside 1 to [`MAX_LINE_PULSE_MS`] ms.
    #[error("duration must be between 1 and {MAX_LINE_PULSE_MS} ms, got {0}")]
    InvalidDuration(u32),
    /// A baud rate of 0 (#6931).
    #[error("the baud rate must be a positive number, got {0}")]
    InvalidBaudRate(u32),
    /// The port cannot switch its baud rate while open (#6931).
    #[error("this serial port cannot change its baud rate while open")]
    BaudRateUnsupported,
    /// The port refused the change (unplugged, driver without the ioctl, …).
    #[error("serial line control failed: {0}")]
    Io(#[from] std::io::Error),
    /// The agent hosting the port refused or failed the action (#6761). The
    /// message is the agent's own, already worded for the user.
    #[error("{0}")]
    Remote(String),
}

/// Line control of a serial session wherever its port is (#6761): the port
/// itself for a direct session ([`SerialLineControl`]), or the agent host for
/// an agent-hosted one, where the action travels to the session daemon that
/// owns the port.
#[async_trait::async_trait]
pub trait SerialLine: Send + Sync {
    /// The lines' current levels.
    async fn line_state(&self) -> Result<SerialLineState, SerialLineError>;
    /// Run one action and return the lines' levels afterwards.
    async fn apply_action(
        &self,
        action: SerialLineAction,
    ) -> Result<SerialLineState, SerialLineError>;
}

#[async_trait::async_trait]
impl SerialLine for SerialLineControl {
    async fn line_state(&self) -> Result<SerialLineState, SerialLineError> {
        Ok(self.state())
    }

    async fn apply_action(
        &self,
        action: SerialLineAction,
    ) -> Result<SerialLineState, SerialLineError> {
        self.apply(action).await
    }
}

/// The line operations of an open serial port: the seam tests fake.
pub trait SerialLinePort: Send + Sync {
    /// Enter (`true`) or leave the BREAK condition.
    fn set_break(&self, on: bool) -> std::io::Result<()>;
    /// Set the DTR line.
    fn set_dtr(&self, on: bool) -> std::io::Result<()>;
    /// Set the RTS line.
    fn set_rts(&self, on: bool) -> std::io::Result<()>;
    /// Read the Data Set Ready input line (#6770).
    fn read_dsr(&self) -> std::io::Result<bool>;
    /// Read the Clear To Send input line (#6770).
    fn read_cts(&self) -> std::io::Result<bool>;
    /// Read the Carrier Detect input line (#6770).
    fn read_cd(&self) -> std::io::Result<bool>;
    /// Read the Ring Indicator input line (#6770).
    fn read_ri(&self) -> std::io::Result<bool>;
    /// Whether [`set_baud_rate`](Self::set_baud_rate) can reconfigure the
    /// open port (#6931). A port that cannot keeps the default `false`.
    fn can_set_baud_rate(&self) -> bool {
        false
    }
    /// Reconfigure the open port to `baud_rate`, keeping its other framing
    /// (#6931). On failure the port must be left at its previous rate.
    fn set_baud_rate(&self, baud_rate: u32) -> std::io::Result<()> {
        let _ = baud_rate;
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "baud rate change not supported",
        ))
    }
}

/// Line control of one open serial port, shared by the session and every
/// caller that acts on it.
pub struct SerialLineControl {
    port: Arc<dyn SerialLinePort>,
    state: Mutex<SerialLineState>,
    /// Serializes actions, so a BREAK or a pulse is never interleaved with a
    /// DTR/RTS change and the restore at its end writes the right level.
    busy: tokio::sync::Mutex<()>,
}

impl SerialLineControl {
    /// Line control of a port the OS just opened (DTR and RTS raised).
    pub fn new(port: Arc<dyn SerialLinePort>, rts_flow_controlled: bool) -> Self {
        Self {
            port,
            state: Mutex::new(SerialLineState {
                dtr: true,
                rts: true,
                rts_flow_controlled,
                baud_rate: None,
            }),
            busy: tokio::sync::Mutex::new(()),
        }
    }

    /// Record the rate the port was opened at (#6931). The state reports it,
    /// and so offers [`SerialLineAction::SetBaudRate`], only when the port can
    /// switch its rate while open.
    pub fn with_baud_rate(self, baud_rate: u32) -> Self {
        if self.port.can_set_baud_rate() {
            self.update(|s| s.baud_rate = Some(baud_rate));
        }
        self
    }

    /// The lines' current levels.
    pub fn state(&self) -> SerialLineState {
        *self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Read the input lines (DSR, CTS, CD, RI) from the device (#6770).
    ///
    /// Waits for a running BREAK or DTR pulse to finish, so the reading
    /// reflects settled output levels rather than the middle of a pulse.
    pub async fn read_inputs(&self) -> Result<SerialInputLines, SerialLineError> {
        let _busy = self.busy.lock().await;
        Ok(SerialInputLines {
            dsr: self.port.read_dsr()?,
            cts: self.port.read_cts()?,
            cd: self.port.read_cd()?,
            ri: self.port.read_ri()?,
        })
    }

    fn update(&self, f: impl FnOnce(&mut SerialLineState)) -> SerialLineState {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        f(&mut state);
        *state
    }

    /// Run one action and return the lines' levels afterwards.
    ///
    /// A BREAK or a DTR pulse waits out its duration before returning. If the
    /// future is dropped mid-way, the line is still restored (a guard ends the
    /// BREAK or writes DTR back), so the port is never left held.
    pub async fn apply(
        &self,
        action: SerialLineAction,
    ) -> Result<SerialLineState, SerialLineError> {
        let _busy = self.busy.lock().await;
        match action {
            SerialLineAction::SendBreak { duration_ms } => {
                let duration = checked_duration(duration_ms)?;
                self.port.set_break(true)?;
                let guard = RestoreGuard::new(|| self.port.set_break(false));
                tokio::time::sleep(duration).await;
                guard.finish()?;
                Ok(self.state())
            }
            SerialLineAction::SetDtr { on } => {
                self.port.set_dtr(on)?;
                Ok(self.update(|s| s.dtr = on))
            }
            SerialLineAction::SetRts { on } => {
                if self.state().rts_flow_controlled {
                    return Err(SerialLineError::RtsFlowControlled);
                }
                self.port.set_rts(on)?;
                Ok(self.update(|s| s.rts = on))
            }
            SerialLineAction::PulseDtr { duration_ms } => {
                let duration = checked_duration(duration_ms)?;
                let level = self.state().dtr;
                self.port.set_dtr(!level)?;
                let guard = RestoreGuard::new(|| self.port.set_dtr(level));
                tokio::time::sleep(duration).await;
                guard.finish()?;
                Ok(self.state())
            }
            SerialLineAction::SetBaudRate { baud_rate } => {
                if baud_rate == 0 {
                    return Err(SerialLineError::InvalidBaudRate(baud_rate));
                }
                if self.state().baud_rate.is_none() {
                    return Err(SerialLineError::BaudRateUnsupported);
                }
                self.port.set_baud_rate(baud_rate)?;
                Ok(self.update(|s| s.baud_rate = Some(baud_rate)))
            }
        }
    }
}

fn checked_duration(ms: u32) -> Result<Duration, SerialLineError> {
    if ms == 0 || ms > MAX_LINE_PULSE_MS {
        return Err(SerialLineError::InvalidDuration(ms));
    }
    Ok(Duration::from_millis(u64::from(ms)))
}

/// Runs a restore once: on [`finish`](Self::finish), or on drop when the
/// action's future was cancelled mid-pulse.
struct RestoreGuard<F: FnMut() -> std::io::Result<()>> {
    restore: Option<F>,
}

impl<F: FnMut() -> std::io::Result<()>> RestoreGuard<F> {
    fn new(restore: F) -> Self {
        Self {
            restore: Some(restore),
        }
    }

    fn finish(mut self) -> std::io::Result<()> {
        match self.restore.take() {
            Some(mut restore) => restore(),
            None => Ok(()),
        }
    }
}

impl<F: FnMut() -> std::io::Result<()>> Drop for RestoreGuard<F> {
    fn drop(&mut self) {
        if let Some(mut restore) = self.restore.take() {
            // Best effort: a cancelled action has nobody to report to.
            let _ = restore();
        }
    }
}

#[cfg(test)]
#[path = "serial_line_tests.rs"]
mod tests;

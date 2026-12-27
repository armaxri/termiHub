//! The agent's log level and verbose protocol tracing, applied live from the
//! desktop's agent settings (#9473).
//!
//! The desktop sends [`AgentSettings::log_level`] and
//! [`AgentSettings::verbose_tracing`] in `initialize` and again in
//! `agent.settingsUpdate`. Both handlers call [`apply`], which:
//!
//! - reloads every tracing sink's `EnvFilter` (each one installed behind a
//!   `tracing_subscriber::reload` layer by `main`) to the new level. An
//!   operator override still wins: `RUST_LOG` for the stderr sink, and
//!   `TERMIHUB_AGENT_FILE_LOG` or the `log-filter` file for the file sink;
//! - switches the protocol trace on or off: with it on, every JSON-RPC
//!   request, response and notification the transport handles is logged at
//!   INFO under [`RPC_TRACE_TARGET`], with secrets redacted (see
//!   `io::log_redaction`).
//!
//! Before the first `initialize` the sinks run at their startup level, so a
//! process that never gets settings (a session daemon, the registry) logs
//! exactly as before.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use termihub_core::protocol::methods::AgentSettings;

/// Target of the verbose protocol trace records.
pub const RPC_TRACE_TARGET: &str = "termihub_agent::rpc_trace";

/// Directive that lets the protocol trace through a sink's filter whatever
/// its level, appended while verbose tracing is on.
pub const RPC_TRACE_DIRECTIVE: &str = "termihub_agent::rpc_trace=info";

/// The log settings a sink's filter is built from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct LogSettings {
    /// The requested level, when the desktop sent a valid one. `None` keeps
    /// the sink's startup default.
    pub level: Option<&'static str>,
    /// Whether the protocol trace is on.
    pub verbose: bool,
}

impl LogSettings {
    /// The log settings carried by the desktop's agent settings.
    pub fn from_agent_settings(settings: &AgentSettings) -> Self {
        Self {
            level: normalize_level(&settings.log_level),
            verbose: settings.verbose_tracing,
        }
    }
}

/// A sink's reload hook: rebuilds its filter from the settings.
type Reloader = Box<dyn Fn(LogSettings) + Send + Sync>;

/// The installed sinks' reload hooks, set once by `main`.
static RELOADERS: OnceLock<Vec<Reloader>> = OnceLock::new();

/// Whether the protocol trace is on.
static VERBOSE: AtomicBool = AtomicBool::new(false);

/// Register the sinks' reload hooks. Only the first call takes effect.
pub fn install(reloaders: Vec<Reloader>) {
    let _ = RELOADERS.set(reloaders);
}

/// Apply the desktop's agent settings to the running agent's logging.
pub fn apply(settings: &AgentSettings) {
    apply_log_settings(LogSettings::from_agent_settings(settings));
}

/// Apply `settings` to the protocol trace switch and every installed sink.
pub fn apply_log_settings(settings: LogSettings) {
    VERBOSE.store(settings.verbose, Ordering::Release);
    if let Some(reloaders) = RELOADERS.get() {
        for reload in reloaders {
            reload(settings);
        }
    }
}

/// Whether the protocol trace is on.
pub fn verbose_tracing() -> bool {
    VERBOSE.load(Ordering::Acquire)
}

/// A settings log level as a filter level, or `None` when it is not one of
/// `trace`, `debug`, `info`, `warn` (or `warning`) and `error`.
pub fn normalize_level(level: &str) -> Option<&'static str> {
    match level.trim().to_ascii_lowercase().as_str() {
        "trace" => Some("trace"),
        "debug" => Some("debug"),
        "info" => Some("info"),
        "warn" | "warning" => Some("warn"),
        "error" => Some("error"),
        _ => None,
    }
}

/// `directive` with the protocol trace let through when `verbose` is on.
pub fn with_rpc_trace(directive: String, verbose: bool) -> String {
    if verbose {
        format!("{directive},{RPC_TRACE_DIRECTIVE}")
    } else {
        directive
    }
}

#[cfg(test)]
#[path = "log_control_tests.rs"]
mod tests;

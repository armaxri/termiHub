//! Desktop helpers for per-session output logging (#1960).
//!
//! The core [`SessionLogger`](termihub_core::output::session_log::SessionLogger)
//! is date-library free and takes an injected clock. This module supplies the
//! desktop wiring: a `chrono`-based clock for per-line timestamps and the
//! default transcript location (`<connection>-<timestamp>.log` beside the app
//! diagnostics log).

use std::path::PathBuf;

use chrono::Local;
use termihub_core::output::session_log::{default_log_filename, ensure_private_dir, Clock};
use tracing::warn;

use crate::utils::file_log;

/// A clock producing millisecond-precision local timestamps for line prefixes.
pub fn desktop_clock() -> Clock {
    Box::new(|| Local::now().format("%Y-%m-%d %H:%M:%S%.3f").to_string())
}

/// The default directory for per-session transcripts: a `sessions` subfolder
/// beside the platform app-log directory (`file_log::log_dir()`).
///
/// Callers that write into it make it owner-only first with
/// [`ensure_private_dir`](termihub_core::output::session_log::ensure_private_dir)
/// (#7761); see [`default_session_log_path`].
pub fn default_session_log_dir() -> Option<PathBuf> {
    file_log::log_dir().map(|d| d.join("sessions"))
}

/// Build the default transcript path for a session titled `title`.
///
/// Yields `<default dir>/<sanitized-title>-<YYYYMMDD-HHMMSS>.log`. `None` when
/// the platform log directory cannot be resolved.
///
/// Also makes sure the default folder exists and, on Unix, is `0700`: a
/// folder an older build created with the umask default is tightened (#7761).
/// A failure there is logged and does not stop logging; opening the
/// transcript reports any real problem.
pub fn default_session_log_path(title: &str) -> Option<PathBuf> {
    let dir = default_session_log_dir()?;
    if let Err(e) = ensure_private_dir(&dir) {
        warn!(path = %dir.display(), error = %e, "could not make the session-log folder private");
    }
    let stamp = Local::now().format("%Y%m%d-%H%M%S").to_string();
    Some(dir.join(default_log_filename(title, &stamp)))
}

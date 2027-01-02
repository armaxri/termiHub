//! Desktop helpers for per-session output logging (#1960).
//!
//! The core [`SessionLogger`](termihub_core::output::session_log::SessionLogger)
//! is date-library free and takes an injected clock. This module supplies the
//! desktop wiring: a `chrono`-based clock for per-line timestamps and the
//! default transcript location (`<name>-<timestamp>.log` beside the app
//! diagnostics log, named after the tab, #10232), plus the retention sweep of
//! that default folder (#7761).
//!
//! Retention applies only to the default `sessions` folder: a transcript the
//! user saved to a path of their own choosing is never deleted.

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use chrono::Local;
use termihub_core::output::session_log::{default_log_filename, ensure_private_dir, Clock};
use termihub_core::output::session_log_retention::{
    prune_session_logs, RetentionPolicy, DEFAULT_MAX_AGE_DAYS, DEFAULT_MAX_TOTAL_MIB,
};
use tracing::{info, warn};

use crate::connection::settings::AppSettings;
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
/// (#7761); see [`default_session_log_path_in`].
pub fn default_session_log_dir() -> Option<PathBuf> {
    file_log::log_dir().map(|d| d.join("sessions"))
}

/// The name a default transcript is called after (#10232): what the user sees
/// for the terminal, the tab's title (or, without one, the saved connection's
/// name) as the frontend sends it, else the session's built title
/// ("bash", "SSH: user@host").
pub fn transcript_title<'a>(requested: Option<&'a str>, built_title: &'a str) -> &'a str {
    requested
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or(built_title)
}

/// Build the default transcript path in `dir` for a session called `name`.
///
/// Yields `<dir>/<sanitized-name>-<YYYYMMDD-HHMMSS>.log`. The stamp is only
/// to the second, so the path may be taken: open it with
/// [`SessionLogConfig::new_file`](termihub_core::output::session_log::SessionLogConfig::new_file),
/// which adds `-2`, `-3`, … rather than share a file (#10232).
///
/// Also makes sure `dir` exists and, on Unix, is `0700`: a folder an older
/// build created with the umask default is tightened (#7761). A failure there
/// is logged and does not stop logging; opening the transcript reports any
/// real problem.
pub fn default_session_log_path_in(dir: &Path, name: &str) -> PathBuf {
    if let Err(e) = ensure_private_dir(dir) {
        warn!(path = %dir.display(), error = %e, "could not make the session-log folder private");
    }
    let stamp = Local::now().format("%Y%m%d-%H%M%S").to_string();
    dir.join(default_log_filename(name, &stamp))
}

/// The retention policy the settings ask for: Settings ▸ Terminal ▸ Session
/// transcripts, 30 days and 1024 MiB when unset (#7761).
pub fn retention_policy(settings: &AppSettings) -> RetentionPolicy {
    RetentionPolicy::from_days_and_mib(
        settings
            .session_log_retention_days
            .unwrap_or(DEFAULT_MAX_AGE_DAYS),
        settings
            .session_log_max_size_mb
            .unwrap_or(DEFAULT_MAX_TOTAL_MIB),
    )
}

/// Sweep `dir` (the default transcript folder) with `policy`, keeping the
/// transcripts in `active`. Best-effort: the outcome is only logged.
pub fn prune_session_log_dir(dir: &Path, policy: &RetentionPolicy, active: &[PathBuf]) {
    match prune_session_logs(dir, policy, SystemTime::now(), active) {
        Ok(report) if !report.deleted.is_empty() => info!(
            deleted = report.deleted.len(),
            freed_bytes = report.freed_bytes,
            "Pruned old session transcripts"
        ),
        Ok(_) => {}
        Err(e) => {
            warn!(path = %dir.display(), error = %e, "session transcript retention sweep failed")
        }
    }
}

/// Sweep the default transcript folder once at startup, off the main thread,
/// so old transcripts go even when logging is never started again (#7761).
/// Nothing is being logged yet, so no transcript is active.
pub fn spawn_startup_retention_sweep(settings: &AppSettings) {
    let Some(dir) = default_session_log_dir() else {
        return;
    };
    let policy = retention_policy(settings);
    let spawned = std::thread::Builder::new()
        .name("session-log-retention".into())
        .spawn(move || prune_session_log_dir(&dir, &policy, &[]));
    if let Err(e) = spawned {
        warn!(error = %e, "could not start the session transcript retention sweep");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    const DAY: Duration = Duration::from_secs(24 * 60 * 60);

    fn settings(json: &str) -> AppSettings {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn unset_settings_give_thirty_days_and_one_gib() {
        let policy = retention_policy(&settings(r#"{"version":"1","externalConnectionFiles":[]}"#));
        assert_eq!(policy.max_age, 30 * DAY);
        assert_eq!(policy.max_total_bytes, 1024 * 1024 * 1024);
    }

    #[test]
    fn set_limits_are_used() {
        let policy = retention_policy(&settings(
            r#"{"version":"1","externalConnectionFiles":[],
                "sessionLogRetentionDays":7,"sessionLogMaxSizeMb":200}"#,
        ));
        assert_eq!(policy.max_age, 7 * DAY);
        assert_eq!(policy.max_total_bytes, 200 * 1024 * 1024);
    }

    #[test]
    fn out_of_range_limits_are_clamped_on_load() {
        let low = settings(
            r#"{"version":"1","externalConnectionFiles":[],
                "sessionLogRetentionDays":0,"sessionLogMaxSizeMb":-5}"#,
        );
        assert_eq!(low.session_log_retention_days, Some(1));
        assert_eq!(low.session_log_max_size_mb, Some(10));
        let high = settings(
            r#"{"version":"1","externalConnectionFiles":[],
                "sessionLogRetentionDays":1e9,"sessionLogMaxSizeMb":1e12}"#,
        );
        assert_eq!(high.session_log_retention_days, Some(3650));
        assert_eq!(high.session_log_max_size_mb, Some(1_048_576));
    }

    #[test]
    fn unset_limits_are_not_written_back() {
        let json =
            serde_json::to_string(&settings(r#"{"version":"1","externalConnectionFiles":[]}"#))
                .unwrap();
        assert!(!json.contains("sessionLog"));
    }

    #[test]
    fn the_sweep_keeps_an_active_transcript() {
        let dir = tempfile::tempdir().unwrap();
        let active = dir.path().join("live.log");
        let old = dir.path().join("old.log");
        std::fs::write(&active, b"live").unwrap();
        std::fs::write(&old, b"old").unwrap();
        // A zero cap asks to delete everything that may be deleted.
        let policy = RetentionPolicy {
            max_age: 365 * DAY,
            max_total_bytes: 0,
        };
        prune_session_log_dir(dir.path(), &policy, std::slice::from_ref(&active));
        assert!(active.exists());
        assert!(!old.exists());
    }

    #[test]
    fn the_tab_title_names_the_transcript() {
        assert_eq!(transcript_title(Some("api"), "bash"), "api");
        assert_eq!(transcript_title(Some("  db  "), "bash"), "db");
    }

    #[test]
    fn a_blank_or_missing_name_falls_back_to_the_built_title() {
        assert_eq!(
            transcript_title(None, "SSH: ana@10.0.0.5"),
            "SSH: ana@10.0.0.5"
        );
        assert_eq!(transcript_title(Some("   "), "bash"), "bash");
    }

    #[test]
    fn the_default_path_is_the_sanitized_name_and_a_stamp() {
        let dir = tempfile::tempdir().unwrap();
        let path = default_session_log_path_in(dir.path(), "Production database");
        let file = path.file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(path.parent(), Some(dir.path()));
        assert!(file.starts_with("Production_database-"), "{file}");
        assert!(file.ends_with(".log"), "{file}");
    }
}

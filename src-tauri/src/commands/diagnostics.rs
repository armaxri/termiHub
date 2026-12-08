//! Local crash reports and the diagnostics export (OBS-010).
//!
//! Everything here reads or writes local files only. The crash notice is
//! fetched by the frontend *after* startup (never awaited on the startup path),
//! and the diagnostics bundle is only written to a path the user chose in a
//! save dialog.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::SystemTime;

use serde::Serialize;
use tauri::State;
use termihub_core::diagnostics::crash_report;
use termihub_core::diagnostics::redact::Redactor;

use crate::terminal::agent_manager::AgentRpcClient;
use crate::utils::agent_crash_notice::{self, AgentCrashNotice, AgentCrashNoticeService};
use crate::utils::agent_crash_reports::{
    self, AgentCrashReportRef, AgentCrashReports, ConnectedAgents,
};
use crate::utils::agent_logs::{self, AgentLogRef, AgentLogs};
use crate::utils::diagnostics_bundle::{self, BuildInfo, BundleEntryInfo};
use crate::utils::file_log;

/// The newest crash report the user has not yet been told about.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct CrashReportNotice {
    /// Report file name (pass to [`read_crash_report`]).
    pub name: String,
    /// Absolute path, for "show in folder" / support.
    pub path: String,
    /// Number of crash reports currently on disk.
    pub total: usize,
}

/// Result of a diagnostics export.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsExportResult {
    /// Where the bundle was written.
    pub path: String,
    /// Number of files in the bundle.
    pub file_count: usize,
}

/// One local crash report, for the list in Settings ▸ General ▸ Diagnostics
/// (#7020). The file name carries its UTC time; no path is sent, so nothing
/// names the user's home folder.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct LocalCrashReport {
    /// Report file name (pass to [`read_crash_report`]).
    pub name: String,
    /// Size in bytes.
    #[cfg_attr(test, ts(type = "number"))]
    pub size: u64,
}

fn crash_dir() -> Option<PathBuf> {
    file_log::log_dir().map(|d| crash_report::crash_dir_in(&d))
}

/// The pending crash notice, if a crash happened since the last acknowledgement.
#[tauri::command]
pub fn get_crash_report_notice() -> Option<CrashReportNotice> {
    let dir = crash_dir()?;
    let pending = crash_report::pending_notice(&dir)?;
    Some(CrashReportNotice {
        name: pending.name,
        path: pending.path.display().to_string(),
        total: crash_report::list_reports(&dir).len(),
    })
}

/// Mark every current crash report as seen, so the notice does not repeat.
#[tauri::command]
pub fn acknowledge_crash_reports() -> Result<(), String> {
    match crash_dir() {
        Some(dir) => crash_report::acknowledge(&dir).map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

/// Read one crash report's (already redacted) text by file name.
#[tauri::command]
pub fn read_crash_report(name: String) -> Result<String, String> {
    let dir = crash_dir().ok_or("no crash-report directory on this platform")?;
    crash_report::read_report(&dir, &name).map_err(|e| e.to_string())
}

/// Every local crash report, newest first, seen or not (#7020): the crash
/// notice is shown once, and this keeps past reports reachable.
#[tauri::command]
pub fn list_crash_reports() -> Vec<LocalCrashReport> {
    crash_dir()
        .map(|dir| local_crash_reports(&dir))
        .unwrap_or_default()
}

fn local_crash_reports(dir: &Path) -> Vec<LocalCrashReport> {
    crash_report::list_reports(dir)
        .into_iter()
        .map(|r| LocalCrashReport {
            name: r.name,
            size: r.size,
        })
        .collect()
}

/// The redacted text one bundle entry will hold, by its name in the zip, so
/// the export dialog shows exactly what the zip will contain (#7020). It runs
/// the same redaction as [`export_diagnostics_bundle`].
#[tauri::command]
pub async fn preview_diagnostics_entry(name: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let log_dir = file_log::log_dir();
        let entries = diagnostics_bundle::plan_bundle(
            log_dir.as_deref(),
            &BuildInfo::current(),
            SystemTime::now(),
        );
        diagnostics_bundle::preview_entry(&entries, &name, &Redactor::for_current_environment())
    })
    .await
    .map_err(|e| format!("previewing the diagnostics file failed: {e}"))?
}

/// The files a diagnostics export would contain, for the preview list.
#[tauri::command]
pub fn preview_diagnostics_bundle() -> Vec<BundleEntryInfo> {
    let log_dir = file_log::log_dir();
    diagnostics_bundle::plan_bundle(log_dir.as_deref(), &BuildInfo::current(), SystemTime::now())
        .into_iter()
        .map(|e| e.info)
        .collect()
}

/// The crash reports of every **already connected** remote agent, for the
/// export preview (#3574). An agent too old to share them is listed with
/// `supported: false`; nothing connects to an agent that is not connected.
#[tauri::command]
pub async fn list_agent_crash_reports(
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<Vec<AgentCrashReports>, String> {
    let manager = agent_manager.inner().clone();
    tokio::task::spawn_blocking(move || {
        agent_crash_reports::list_connected_agent_reports(&ConnectedAgents(manager.as_ref()))
    })
    .await
    .map_err(|e| format!("listing agent crash reports failed: {e}"))
}

/// The log files of every **already connected** remote agent, for the export
/// preview (#4519). An agent too old to share them is listed with
/// `supported: false`; nothing connects to an agent that is not connected.
#[tauri::command]
pub async fn list_agent_logs(
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<Vec<AgentLogs>, String> {
    let manager = agent_manager.inner().clone();
    tokio::task::spawn_blocking(move || {
        agent_logs::list_connected_agent_logs(&ConnectedAgents(manager.as_ref()))
    })
    .await
    .map_err(|e| format!("listing agent log files failed: {e}"))
}

/// Pending "agent crashed since last connect" notices (#3593). Changes are
/// also pushed as the `agent-crash-notices-changed` event.
#[tauri::command]
pub fn get_agent_crash_notices(
    service: State<'_, Arc<AgentCrashNoticeService>>,
) -> Vec<AgentCrashNotice> {
    service.pending()
}

/// Mark `name` (and every older report) of `agent_id` as seen, so its notice
/// is not shown again (#3593).
#[tauri::command]
pub fn acknowledge_agent_crash_notice(
    agent_id: String,
    name: String,
    app: tauri::AppHandle,
    service: State<'_, Arc<AgentCrashNoticeService>>,
) {
    if service.acknowledge(&agent_id, &name) {
        agent_crash_notice::emit_pending(&app, &service);
    }
}

/// Read one crash report of an already-connected agent for the viewer
/// (#3593), over the existing connection, capped and redacted again locally.
#[tauri::command]
pub async fn read_agent_crash_report(
    agent_id: String,
    name: String,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<String, String> {
    let manager = agent_manager.inner().clone();
    tokio::task::spawn_blocking(move || {
        agent_crash_reports::read_agent_report_text(
            &ConnectedAgents(manager.as_ref()),
            &agent_id,
            &name,
            &Redactor::for_current_environment(),
        )
    })
    .await
    .map_err(|e| format!("reading the agent crash report failed: {e}"))?
}

/// Redact free text before it leaves the app (#7017): Log Viewer copy and
/// save, and "Copy debug info". It is the same pass the diagnostics zip uses,
/// so every way out masks secrets, host names, IP addresses, usernames and home
/// paths alike. The frontend never falls back to the unredacted text when this
/// fails.
#[tauri::command]
pub async fn redact_diagnostic_text(text: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || redact_text(&Redactor::for_current_environment(), &text))
        .await
        .map_err(|e| format!("redacting the text failed: {e}"))
}

/// The pure core of [`redact_diagnostic_text`], with the redactor injected so
/// tests use made-up machine facts instead of the real environment.
fn redact_text(redactor: &Redactor, text: &str) -> String {
    redactor.redact(text)
}

/// Write the redacted diagnostics zip to the user-chosen `destination`.
///
/// `agent_reports` are the remote agent crash reports the user kept selected in
/// the preview (#3574); they are fetched from their (connected) agents over the
/// existing connection, capped, and redacted again locally before bundling.
/// `agent_logs` are the remote agent log files the user kept selected (#4519),
/// fetched and bounded the same way, under `agents/<agent>/logs/`.
#[tauri::command]
pub async fn export_diagnostics_bundle(
    destination: String,
    agent_reports: Option<Vec<AgentCrashReportRef>>,
    agent_logs: Option<Vec<AgentLogRef>>,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<DiagnosticsExportResult, String> {
    let dest = validate_destination(&destination)?;
    let manager = agent_manager.inner().clone();
    let selection = agent_reports.unwrap_or_default();
    let log_selection = agent_logs.unwrap_or_default();
    tokio::task::spawn_blocking(move || {
        let log_dir = file_log::log_dir();
        let mut entries = diagnostics_bundle::plan_bundle(
            log_dir.as_deref(),
            &BuildInfo::current(),
            SystemTime::now(),
        );
        if !selection.is_empty() {
            entries.extend(agent_crash_reports::fetch_agent_report_entries(
                &ConnectedAgents(manager.as_ref()),
                &selection,
            ));
        }
        if !log_selection.is_empty() {
            entries.extend(agent_logs::fetch_agent_log_entries(
                &ConnectedAgents(manager.as_ref()),
                &log_selection,
            ));
        }
        let redactor = Redactor::for_current_environment();
        let file_count = diagnostics_bundle::write_bundle(&dest, &entries, &redactor)
            .map_err(|e| format!("failed to write diagnostics bundle: {e}"))?;
        tracing::info!(file_count, "diagnostics bundle exported");
        Ok(DiagnosticsExportResult {
            path: dest.display().to_string(),
            file_count,
        })
    })
    .await
    .map_err(|e| format!("diagnostics export task failed: {e}"))?
}

/// Require an absolute `.zip` path whose parent directory exists.
fn validate_destination(destination: &str) -> Result<PathBuf, String> {
    let path = Path::new(destination.trim());
    if !path.is_absolute() {
        return Err("the export destination must be an absolute path".into());
    }
    let is_zip = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("zip"));
    if !is_zip {
        return Err("the export destination must be a .zip file".into());
    }
    if !path.parent().is_some_and(Path::is_dir) {
        return Err("the export destination's folder does not exist".into());
    }
    Ok(path.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;
    use termihub_core::diagnostics::redact::RedactionContext;

    /// A redactor for a made-up machine: user `alice` on `alice-mbp`.
    fn made_up_redactor() -> Redactor {
        Redactor::new(RedactionContext {
            home_dirs: vec!["/Users/alice".into()],
            usernames: vec!["alice".into()],
            hostnames: vec!["alice-mbp".into()],
        })
    }

    #[test]
    fn log_text_masks_hosts_ips_users_and_home_paths() {
        let log = "12:00:00.000 INFO  termihub::ssh connecting deploy@build-01.corp.example.com \
                   (10.20.30.40) key /Users/alice/.ssh/id_ed25519 on alice-mbp \
                   for /home/bob/project password=hunter2";
        let out = redact_text(&made_up_redactor(), log);
        for leaked in [
            "deploy",
            "build-01",
            "corp.example.com",
            "10.20.30.40",
            "alice",
            "/Users/alice",
            "bob",
            "hunter2",
        ] {
            assert!(!out.contains(leaked), "{leaked:?} leaked in {out:?}");
        }
        assert!(out.contains("[user]@[host]"), "{out}");
        assert!(out.contains("[ip]"), "{out}");
        assert!(out.contains("~/.ssh/id_ed25519"), "{out}");
        assert!(out.contains("termihub::ssh"), "{out}");
    }

    #[test]
    fn debug_info_log_path_becomes_home_relative() {
        let info = "Log file:         /Users/alice/Library/Logs/termihub/termihub.log";
        let out = redact_text(&made_up_redactor(), info);
        assert_eq!(
            out,
            "Log file:         ~/Library/Logs/termihub/termihub.log"
        );
    }

    #[test]
    fn redaction_is_idempotent() {
        let r = made_up_redactor();
        let once = redact_text(&r, "ssh alice@10.0.0.7 in /Users/alice/work");
        assert_eq!(redact_text(&r, &once), once);
    }

    #[test]
    fn destination_must_be_an_absolute_zip_in_an_existing_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let ok = tmp.path().join("diag.zip");
        assert_eq!(validate_destination(ok.to_str().unwrap()).unwrap(), ok);
        assert!(validate_destination("diag.zip").is_err());
        assert!(validate_destination(tmp.path().join("diag.txt").to_str().unwrap()).is_err());
        assert!(
            validate_destination(tmp.path().join("nope").join("d.zip").to_str().unwrap()).is_err()
        );
    }

    #[test]
    fn local_crash_reports_are_listed_newest_first_without_paths() {
        let tmp = tempfile::tempdir().unwrap();
        for name in [
            "crash-20260101T000000Z-1.txt",
            "crash-20260202T000000Z-2.txt",
            "notes.txt",
        ] {
            std::fs::write(tmp.path().join(name), "panic").unwrap();
        }
        let names: Vec<String> = local_crash_reports(tmp.path())
            .into_iter()
            .map(|r| r.name)
            .collect();
        assert_eq!(
            names,
            [
                "crash-20260202T000000Z-2.txt",
                "crash-20260101T000000Z-1.txt"
            ]
        );
        assert!(local_crash_reports(&tmp.path().join("missing")).is_empty());
    }

    #[test]
    fn preview_always_includes_readme_and_system_info() {
        let names: Vec<String> = preview_diagnostics_bundle()
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(&names[..2], ["README.txt", "system-info.txt"]);
        assert!(!names.iter().any(|n| n.contains("sessions")));
    }
}

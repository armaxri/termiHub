//! Tauri commands for scheduled automations.

use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, Runtime, State};

use crate::schedules::config::ScheduleRule;
use crate::schedules::manager::{
    RunCoverage, ScheduleInput, ScheduleManager, ScheduleView, SchedulerState, WindowRunReport,
};
use crate::schedules::runner::{EVENT_SCHEDULES_CHANGED, EVENT_SCHEDULE_FIRE};
use crate::utils::errors::TerminalError;

fn notify<R: Runtime>(app: &AppHandle<R>) {
    if let Err(e) = app.emit(EVENT_SCHEDULES_CHANGED, ()) {
        tracing::warn!("failed to emit {EVENT_SCHEDULES_CHANGED}: {e}");
    }
}

/// The scheduler state: the global pause switch and every schedule with its
/// next run time.
#[tauri::command]
pub fn list_schedules(
    manager: State<'_, Arc<ScheduleManager>>,
) -> Result<SchedulerState, TerminalError> {
    manager.state(chrono::Utc::now(), &chrono::Local)
}

/// Add or update a schedule. New schedules are stored disabled; changing the
/// action or targets disables the schedule until it is confirmed again.
#[tauri::command]
pub fn save_schedule<R: Runtime>(
    schedule: ScheduleInput,
    app: AppHandle<R>,
    manager: State<'_, Arc<ScheduleManager>>,
) -> Result<ScheduleView, TerminalError> {
    let view = manager.save(schedule, chrono::Utc::now(), &chrono::Local)?;
    notify(&app);
    Ok(view)
}

/// Delete a schedule.
#[tauri::command]
pub fn delete_schedule<R: Runtime>(
    schedule_id: String,
    app: AppHandle<R>,
    manager: State<'_, Arc<ScheduleManager>>,
) -> Result<(), TerminalError> {
    manager.delete(&schedule_id)?;
    notify(&app);
    Ok(())
}

/// Put the schedules in the given id order, the user's order in the sidebar
/// (#7906).
#[tauri::command]
pub fn reorder_schedules<R: Runtime>(
    schedule_ids: Vec<String>,
    app: AppHandle<R>,
    manager: State<'_, Arc<ScheduleManager>>,
) -> Result<(), TerminalError> {
    manager.reorder(&schedule_ids)?;
    notify(&app);
    Ok(())
}

/// Enable or disable a schedule. The first enable must pass `confirmed: true`
/// (the user confirmed the hosts it sends input to).
#[tauri::command]
pub fn set_schedule_enabled<R: Runtime>(
    schedule_id: String,
    enabled: bool,
    confirmed: bool,
    app: AppHandle<R>,
    manager: State<'_, Arc<ScheduleManager>>,
) -> Result<ScheduleView, TerminalError> {
    let view = manager.set_enabled(
        &schedule_id,
        enabled,
        confirmed,
        chrono::Utc::now(),
        &chrono::Local,
    )?;
    notify(&app);
    Ok(view)
}

/// Run a schedule now, as the user asked with its row's "Run now…" (#9551):
/// its automation on its targets under the unattended rules, sent to the
/// listening windows as a `schedule-fire` and recorded as a manual run. Fails
/// while it is already running.
#[tauri::command]
pub fn run_schedule_now<R: Runtime>(
    schedule_id: String,
    app: AppHandle<R>,
    manager: State<'_, Arc<ScheduleManager>>,
) -> Result<(), TerminalError> {
    let windows: Vec<String> = app.webview_windows().keys().cloned().collect();
    let fire = manager.run_now(&schedule_id, chrono::Utc::now(), &windows)?;
    if let Err(e) = app.emit(EVENT_SCHEDULE_FIRE, &fire) {
        tracing::warn!("failed to emit {EVENT_SCHEDULE_FIRE}: {e}");
    }
    notify(&app);
    Ok(())
}

/// When `rule` would run next: shown in the editor before saving. `schedule_id`
/// is the schedule being edited, if any.
#[tauri::command]
pub fn preview_schedule_next_run(
    schedule_id: Option<String>,
    rule: ScheduleRule,
    manager: State<'_, Arc<ScheduleManager>>,
) -> Result<Option<String>, TerminalError> {
    manager.preview_next_run(
        schedule_id.as_deref(),
        &rule,
        chrono::Utc::now(),
        &chrono::Local,
    )
}

/// Clear the recorded attempts of these schedules (none named: of all).
#[tauri::command]
pub fn clear_schedule_history<R: Runtime>(
    schedule_ids: Option<Vec<String>>,
    app: AppHandle<R>,
    manager: State<'_, Arc<ScheduleManager>>,
) -> Result<(), TerminalError> {
    if manager.clear_history(schedule_ids.as_deref())? {
        notify(&app);
    }
    Ok(())
}

/// Pause or resume all schedules.
#[tauri::command]
pub fn set_schedules_paused<R: Runtime>(
    paused: bool,
    app: AppHandle<R>,
    manager: State<'_, Arc<ScheduleManager>>,
) -> Result<SchedulerState, TerminalError> {
    let state = manager.set_paused(paused, chrono::Utc::now(), &chrono::Local)?;
    notify(&app);
    Ok(state)
}

/// A window's report of a fired run (`token` from the `schedule-fire` event).
#[tauri::command]
pub fn report_schedule_run<R: Runtime>(
    token: String,
    report: WindowRunReport,
    window: tauri::Window<R>,
    app: AppHandle<R>,
    manager: State<'_, Arc<ScheduleManager>>,
) -> Result<(), TerminalError> {
    report_run(&app, &manager, &token, window.label(), report)
}

/// Record window `label`'s report for run `token`; notify only when it
/// settled the run (an unknown or stale token is ignored).
fn report_run<R: Runtime>(
    app: &AppHandle<R>,
    manager: &ScheduleManager,
    token: &str,
    label: &str,
    report: WindowRunReport,
) -> Result<(), TerminalError> {
    if manager.report(token, label, report, chrono::Utc::now())? {
        notify(app);
    }
    Ok(())
}

/// This window's frontend is listening for `schedule-fire` (called on boot and
/// after a reload). Fired runs only go to registered windows.
#[tauri::command]
pub fn register_schedule_window<R: Runtime>(
    window: tauri::Window<R>,
    manager: State<'_, Arc<ScheduleManager>>,
) {
    manager.mark_window_ready(window.label());
}

/// This window received the fired run `token` and will report its outcome;
/// `connected` are the target connection ids it runs on itself (#3878).
#[tauri::command]
pub fn ack_schedule_run<R: Runtime>(
    token: String,
    connected: Vec<String>,
    window: tauri::Window<R>,
    manager: State<'_, Arc<ScheduleManager>>,
) {
    manager.ack(&token, window.label(), &connected);
}

/// The targets the other windows of run `token` connect themselves (#3878),
/// asked by the fire's connect window before it connects anything.
#[tauri::command]
pub fn schedule_run_coverage<R: Runtime>(
    token: String,
    window: tauri::Window<R>,
    manager: State<'_, Arc<ScheduleManager>>,
) -> RunCoverage {
    manager.coverage(&token, window.label())
}

#[cfg(test)]
#[path = "schedules_tests.rs"]
mod schedules_tests;

//! Wire types of the scheduler and the pure helpers that validate
//! editor input and fold window reports into a recorded result.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use super::config::{
    MissedRunPolicy, Schedule, ScheduleAction, ScheduleRule, ScheduleRunOutcome, ScheduleRunResult,
    ScheduleTargets,
};
use super::timing::validate_rule;
use crate::utils::errors::TerminalError;

/// Longest accepted schedule name, in characters.
pub const MAX_NAME_CHARS: usize = 120;

/// The payload of the `schedule-fire` event: run `action` on `targets`, then
/// report back with `token`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ScheduleFire {
    /// Correlates the windows' reports with this run.
    pub token: String,
    /// The schedule that fired.
    pub schedule_id: String,
    /// Its name (for the toast and logs).
    pub schedule_name: String,
    /// What to run.
    pub action: ScheduleAction,
    /// Where to run it.
    pub targets: ScheduleTargets,
    /// `true` when this is a catch-up for a missed slot.
    pub catch_up: bool,
    /// `true` when the user started it with the row's "Run now…" (#9551): the
    /// window records its runs as the user's, under the same unattended rules.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub manual: bool,
    /// For a schedule with "Connect if not connected" (#3527): the one window
    /// that connects the targets not connected there — unattended — before it
    /// runs, and closes the tabs it opened afterwards. Every other window runs
    /// on its connected terminals only. Absent when the schedule does not
    /// connect (every window runs on its connected terminals, as before).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub connect_window: Option<String>,
}

/// What the other windows of a fired run connect (#3878): the answer to the
/// fire's `connectWindow` asking which targets it must not connect again.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct RunCoverage {
    /// `true` once every other window of the run acknowledged it (so
    /// `connected_elsewhere` is complete), or when the run is unknown.
    pub settled: bool,
    /// Target connection ids another window of the run has connected and
    /// runs on itself, sorted and deduplicated.
    pub connected_elsewhere: Vec<String>,
}

/// One window's report of a fired run.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WindowRunReport {
    /// How the run ended in that window (`skipped` = nothing ran there).
    pub outcome: ScheduleRunOutcome,
    /// Detail: the skip reason or the failure.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub message: Option<String>,
    /// Terminals the run was started on in that window.
    #[serde(default)]
    pub targets_run: u32,
    /// Automation run-history record ids the run produced in that window.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub run_ids: Vec<String>,
}

/// A schedule plus its live scheduling state, as the UI shows it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ScheduleView {
    /// The stored schedule.
    #[serde(flatten)]
    pub schedule: Schedule,
    /// RFC 3339 time of the next run (enabled schedules only).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub next_run_at: Option<String>,
    /// Whether a fired run is still in flight.
    pub running: bool,
}

/// The whole scheduler state, as the UI shows it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct SchedulerState {
    /// The global pause switch.
    pub paused: bool,
    /// Every schedule, in stored order.
    pub schedules: Vec<ScheduleView>,
}

/// The user-editable part of a schedule, sent by the editor.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ScheduleInput {
    /// Existing id to update, or a fresh id for a new schedule (empty → one
    /// is generated).
    #[serde(default)]
    pub id: String,
    /// Name.
    pub name: String,
    /// Optional short description (#5757); blank → none.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    /// What to run.
    pub action: ScheduleAction,
    /// Where to run it.
    pub targets: ScheduleTargets,
    /// When to run it.
    pub rule: ScheduleRule,
    /// Missed-run policy (default: skip).
    #[serde(default)]
    pub missed_runs: MissedRunPolicy,
    /// "Connect if not connected" (#3527, default off).
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub connect_if_needed: bool,
}

/// What a tick decided.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct TickResult {
    /// Runs to emit to the windows.
    pub fires: Vec<ScheduleFire>,
    /// Whether any schedule's visible state changed (emit `schedules-changed`).
    pub changed: bool,
}

/// Longest schedule description, in characters (#5757; the editors' limit).
pub(crate) const MAX_DESCRIPTION_CHARS: usize = 80;

/// One line, trimmed; blank → `None` (#5757). Line breaks become spaces.
pub(crate) fn normalize_description(value: Option<String>) -> Option<String> {
    let text = value?.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then_some(text)
}

pub(crate) fn err(msg: impl Into<String>) -> TerminalError {
    TerminalError::AutomationError(msg.into())
}

pub(crate) fn validate_input(input: &ScheduleInput) -> Result<(), TerminalError> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(err("Give the schedule a name"));
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(err(format!(
            "Schedule names are at most {MAX_NAME_CHARS} characters"
        )));
    }
    if let Some(description) = normalize_description(input.description.clone()) {
        if description.chars().count() > MAX_DESCRIPTION_CHARS {
            return Err(err(format!(
                "Schedule descriptions are at most {MAX_DESCRIPTION_CHARS} characters"
            )));
        }
    }
    if input.action.automation_id().trim().is_empty() {
        return Err(err("Pick an automation to run"));
    }
    match &input.targets {
        ScheduleTargets::Connections { connection_ids }
            if connection_ids.iter().all(|c| c.trim().is_empty()) =>
        {
            return Err(err("Pick at least one saved connection to run on"));
        }
        ScheduleTargets::BroadcastGroup { group_id } if group_id.trim().is_empty() => {
            return Err(err("Pick a broadcast group to run on"));
        }
        _ => {}
    }
    validate_rule(&input.rule).map_err(err)
}

/// Fold the windows' reports into the run's recorded result: a run fired at
/// `fired_at` that settled at `at`.
pub(crate) fn aggregate(
    reports: &[WindowRunReport],
    catch_up: bool,
    fired_at: DateTime<Utc>,
    at: DateTime<Utc>,
) -> ScheduleRunResult {
    let ran: Vec<&WindowRunReport> = reports
        .iter()
        .filter(|r| r.outcome != ScheduleRunOutcome::Skipped)
        .collect();
    let (outcome, message) = if ran.is_empty() {
        let mut reasons: Vec<String> = Vec::new();
        for r in reports {
            if let Some(m) = &r.message {
                if !reasons.contains(m) {
                    reasons.push(m.clone());
                }
            }
        }
        let message = if reasons.is_empty() {
            "No app window ran the schedule".to_string()
        } else {
            reasons.join("; ")
        };
        (ScheduleRunOutcome::Skipped, Some(message))
    } else {
        let targets: u32 = ran.iter().map(|r| r.targets_run).sum();
        let mut summary = format!(
            "Ran on {targets} terminal{}",
            if targets == 1 { "" } else { "s" }
        );
        // A window that ran but also skipped some targets — an unattended
        // connect that needed input (#3527) — says why; keep it on the record.
        let mut notes: Vec<&str> = Vec::new();
        for r in &ran {
            if let (ScheduleRunOutcome::Completed | ScheduleRunOutcome::Cancelled, Some(m)) =
                (r.outcome, r.message.as_deref())
            {
                if !notes.contains(&m) {
                    notes.push(m);
                }
            }
        }
        if !notes.is_empty() {
            summary = format!("{summary} ({})", notes.join("; "));
        }
        let worst = |o: ScheduleRunOutcome| ran.iter().find(|r| r.outcome == o);
        if let Some(failed) = worst(ScheduleRunOutcome::Failed) {
            let detail = failed
                .message
                .clone()
                .unwrap_or_else(|| "a run failed".into());
            // The reason comes first: it is what the user looks for (#6024).
            let message = if targets == 1 {
                detail
            } else {
                format!("{detail} ({})", lowercase_first(&summary))
            };
            (ScheduleRunOutcome::Failed, Some(message))
        } else if worst(ScheduleRunOutcome::Cancelled).is_some() {
            (
                ScheduleRunOutcome::Cancelled,
                Some(format!("{summary}: canceled")),
            )
        } else {
            (ScheduleRunOutcome::Completed, Some(summary))
        }
    };
    let run_ids = reports
        .iter()
        .flat_map(|r| r.run_ids.iter().cloned())
        .collect();
    ScheduleRunResult {
        run_ids,
        ..fired_result(fired_at, at, outcome, message, catch_up)
    }
}

fn lowercase_first(text: &str) -> String {
    let mut chars = text.chars();
    chars
        .next()
        .map(|c| c.to_lowercase().chain(chars).collect())
        .unwrap_or_default()
}

/// The result of a run fired at `fired_at` that settled at `at`, with its
/// start time and duration.
fn fired_result(
    fired_at: DateTime<Utc>,
    at: DateTime<Utc>,
    outcome: ScheduleRunOutcome,
    message: Option<String>,
    catch_up: bool,
) -> ScheduleRunResult {
    let duration_ms = u64::try_from((at - fired_at).num_milliseconds()).unwrap_or(0);
    ScheduleRunResult {
        at: at.to_rfc3339(),
        started_at: Some(fired_at.to_rfc3339()),
        duration_ms: Some(duration_ms),
        run_ids: Vec::new(),
        outcome,
        message,
        catch_up,
        manual: false,
        missed_due_at: None,
    }
}

/// Why a run was missed.
pub(crate) const MISSED_REASON: &str = "termiHub was closed or the computer was asleep";

pub(crate) fn skipped(
    at: DateTime<Utc>,
    message: impl Into<String>,
    catch_up: bool,
) -> ScheduleRunResult {
    ScheduleRunResult {
        at: at.to_rfc3339(),
        started_at: None,
        duration_ms: None,
        run_ids: Vec::new(),
        outcome: ScheduleRunOutcome::Skipped,
        message: Some(message.into()),
        catch_up,
        manual: false,
        missed_due_at: None,
    }
}

/// The result of a run due at `due` that was missed: termiHub was not running,
/// or the computer slept (#6024). The due time is kept apart from the reason,
/// so the UI can show both in its own words and date format.
pub(crate) fn missed_run(at: DateTime<Utc>, due: DateTime<Utc>) -> ScheduleRunResult {
    ScheduleRunResult {
        missed_due_at: Some(due.to_rfc3339()),
        ..skipped(at, MISSED_REASON, false)
    }
}

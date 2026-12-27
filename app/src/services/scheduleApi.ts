/**
 * Tauri command + event wrappers for scheduled runs.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type {
  RunCoverage,
  ScheduleFire,
  ScheduleInput,
  ScheduleRule,
  ScheduleView,
  SchedulerState,
  WindowRunReport,
} from "@/types/schedule";

/** The scheduler state: the pause switch and every schedule with its next run. */
export async function listSchedules(): Promise<SchedulerState> {
  return await invoke<SchedulerState>("list_schedules");
}

/** Add or update a schedule. New schedules are always stored disabled. */
export async function saveSchedule(schedule: ScheduleInput): Promise<ScheduleView> {
  return await invoke<ScheduleView>("save_schedule", { schedule });
}

/** Store the schedules in this id order, the user's order (#7906). */
export async function reorderSchedules(scheduleIds: string[]): Promise<void> {
  await invoke("reorder_schedules", { scheduleIds });
}

/** Delete a schedule. */
export async function deleteSchedule(scheduleId: string): Promise<void> {
  await invoke("delete_schedule", { scheduleId });
}

/**
 * Enable or disable a schedule. The first enable must pass `confirmed: true`
 * (the user confirmed the hosts the schedule sends input to).
 */
export async function setScheduleEnabled(
  scheduleId: string,
  enabled: boolean,
  confirmed: boolean
): Promise<ScheduleView> {
  return await invoke<ScheduleView>("set_schedule_enabled", { scheduleId, enabled, confirmed });
}

/** When `rule` would run next; `scheduleId` is the schedule being edited, if any. */
export async function previewScheduleNextRun(
  scheduleId: string | null,
  rule: ScheduleRule
): Promise<string | null> {
  return await invoke<string | null>("preview_schedule_next_run", { scheduleId, rule });
}

/** Clear the recorded attempts of these schedules (`null`: of every schedule). */
export async function clearScheduleHistory(scheduleIds: string[] | null): Promise<void> {
  await invoke("clear_schedule_history", { scheduleIds });
}

/** Pause or resume all schedules. */
export async function setSchedulesPaused(paused: boolean): Promise<SchedulerState> {
  return await invoke<SchedulerState>("set_schedules_paused", { paused });
}

/**
 * Run a schedule now, as its row's "Run now…" asks (#9551): the scheduler sends
 * it to the windows as a `schedule-fire` and records it as a manual run.
 * Rejects while it is already running.
 */
export async function runScheduleNow(scheduleId: string): Promise<void> {
  await invoke("run_schedule_now", { scheduleId });
}

/** Tell the scheduler this window listens for fired runs (boot / reload). */
export async function registerScheduleWindow(): Promise<void> {
  await invoke("register_schedule_window");
}

/**
 * Acknowledge receipt of a fired run (this window will report on it), naming
 * the target connection ids this window runs on itself (#3878).
 */
export async function ackScheduleRun(token: string, connected: readonly string[]): Promise<void> {
  await invoke("ack_schedule_run", { token, connected: [...connected] });
}

/**
 * The targets the run's other windows run on themselves, and whether all of
 * them acknowledged it yet — asked by the fire's connect window (#3878).
 */
export async function scheduleRunCoverage(token: string): Promise<RunCoverage> {
  return await invoke<RunCoverage>("schedule_run_coverage", { token });
}

/** Report this window's outcome of a fired run. */
export async function reportScheduleRun(token: string, report: WindowRunReport): Promise<void> {
  await invoke("report_schedule_run", { token, report });
}

/** Listen for fired scheduled runs. */
export async function onScheduleFire(callback: (fire: ScheduleFire) => void): Promise<UnlistenFn> {
  return await listen<ScheduleFire>("schedule-fire", (event) => callback(event.payload));
}

/** Listen for schedule-list changes (a run settled, a next run moved, an edit). */
export async function onSchedulesChanged(callback: () => void): Promise<UnlistenFn> {
  return await listen("schedules-changed", () => callback());
}

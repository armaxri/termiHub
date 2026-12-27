/**
 * The Stop of each scheduled run going on in this window (#9551), by its
 * schedule's id: what the schedule row's Stop calls. It is the same stop as
 * the run's progress toast offers (#9497), so the row and the toast stop a
 * run the same way. A run registers its stop while it types and removes it
 * when it ends.
 */
import { useSyncExternalStore } from "react";

const stops = new Map<string, () => void>();
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) listener();
}

/**
 * Register the stop of schedule `scheduleId`'s run here. Returns the function
 * that removes it again, which the run calls when it ends.
 */
export function registerScheduledRunStop(scheduleId: string, stop: () => void): () => void {
  stops.set(scheduleId, stop);
  changed();
  return () => {
    if (stops.get(scheduleId) !== stop) return;
    stops.delete(scheduleId);
    changed();
  };
}

/** Stop schedule `scheduleId`'s run in this window. `false` when none goes on here. */
export function stopScheduledRun(scheduleId: string): boolean {
  const stop = stops.get(scheduleId);
  if (!stop) return false;
  stop();
  return true;
}

/** Whether this window can stop schedule `scheduleId`'s run now. */
export function canStopScheduledRun(scheduleId: string): boolean {
  return stops.has(scheduleId);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** {@link canStopScheduledRun}, kept current for a row. */
export function useCanStopScheduledRun(scheduleId: string): boolean {
  return useSyncExternalStore(subscribe, () => stops.has(scheduleId));
}

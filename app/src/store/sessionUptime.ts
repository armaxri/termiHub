/**
 * How long each tab's session ran before it ended (#8753).
 *
 * A shell that exits right after it starts — a Docker Shell the image lacks, a
 * broken WSL default shell — never started at all, and the session-end strip
 * says so instead of "Process exited (code 127)". The region carries an exit's
 * code but not when the session started, so this watches the projected
 * `session-lifecycle` view: a session that goes live (appears, or comes back
 * after an exit) starts its clock, reaching `connected` restarts it (the
 * process is up), and its exit stops it. The uptime is fixed at the exit, so a
 * strip rendered later (a background tab) still reads the real figure.
 */
import { clock } from "@/utils/clock";
import { onSessionView, regionExited, type ProjectedSessionLifecycle } from "./sessionBridge";

interface UptimeRecord {
  /** When the session last went live, in clock milliseconds. */
  startedAt: number;
  /** How long it ran, once it ended. */
  uptimeMs?: number;
}

const records = new Map<string, UptimeRecord>();
let firstViewSeen = false;
let wired = false;

/**
 * Fold one view change into the records. Exported for tests; production feeds
 * it through {@link wireSessionUptimeTracker}.
 *
 * @internal
 */
export function foldSessionUptime(
  next: Record<string, ProjectedSessionLifecycle>,
  prev: Record<string, ProjectedSessionLifecycle>,
  now: number = clock.now()
): void {
  const initial = !firstViewSeen;
  firstViewSeen = true;
  for (const [tabId, life] of Object.entries(next)) {
    const before = prev[tabId];
    const exited = regionExited(life);
    const wasExited = before ? regionExited(before) : undefined;
    if (!exited) {
      if (before === undefined || wasExited) {
        records.set(tabId, { startedAt: now });
      } else if (life.status === "connected" && before.status !== "connected") {
        records.set(tabId, { startedAt: now });
      }
      continue;
    }
    if (wasExited) continue;
    const record = records.get(tabId);
    if (record) {
      records.set(tabId, { ...record, uptimeMs: now - record.startedAt });
    } else if (!initial) {
      // A session first seen already ended died before its live state reached
      // this window: it ran for no measurable time. One in the first view was
      // restored from before this window opened, so its uptime is unknown.
      records.set(tabId, { startedAt: now, uptimeMs: 0 });
    }
  }
  for (const tabId of records.keys()) {
    if (!(tabId in next)) records.delete(tabId);
  }
}

/**
 * How long `tabId`'s session ran before it ended, in milliseconds, or
 * `undefined` while it runs or when its start was not seen.
 */
export function sessionUptimeAtExit(tabId: string): number | undefined {
  return records.get(tabId)?.uptimeMs;
}

/** Start watching the session view once (called at store init). */
export function wireSessionUptimeTracker(): void {
  if (wired) return;
  wired = true;
  onSessionView((next, prev) => foldSessionUptime(next, prev));
}

/**
 * Forget every record, for tests.
 *
 * @internal
 */
export function __resetSessionUptimeForTest(): void {
  records.clear();
  firstViewSeen = false;
}

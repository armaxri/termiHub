/**
 * What the root crash screen carries across a window reload (#9371).
 *
 * A reload rebuilds the whole app, so {@link ErrorBoundary}'s retry count
 * starts again at zero. A crash that happens on every load, for example one
 * caused by a restored tab, would then loop between Reload window and the same
 * crash screen with no "This keeps failing" hint. The root crash screen writes
 * how many times in a row the window crashed into `sessionStorage` before it
 * reloads; the next load reads it back once.
 *
 * A crash counts as "in a row" only when it comes soon after the load: a
 * window that ran fine for longer than {@link ROOT_CRASH_LOOP_WINDOW_MS} and
 * then crashed starts the count again at one.
 *
 * The same record asks the next load to skip the startup restore ("Reload
 * without reopening tabs"). The stored session stays on disk.
 */

import { clock } from "@/utils/clock";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";

/** The `sessionStorage` key of the record. */
export const ROOT_CRASH_RELOAD_KEY = "termihub.rootCrashReload";

/** What a reload from the root crash screen hands to the next load. */
export interface RootCrashReload {
  /** How many times in a row the window crashed before this load. */
  crashes: number;
  /** Whether this load skips the startup restore of the tabs. */
  skipRestore: boolean;
}

/** How soon after a load a crash still counts as a repeat of the last one. */
export const ROOT_CRASH_LOOP_WINDOW_MS = 120_000;

const NONE: RootCrashReload = { crashes: 0, skipRestore: false };

/** The record of this load, read once; `null` until first read. */
let carried: RootCrashReload | null = null;
/** When this load read the record ({@link clock}'s monotonic time). */
let readAt = 0;

function parse(raw: string | null): RootCrashReload {
  if (!raw) return NONE;
  const value: unknown = JSON.parse(raw);
  if (typeof value !== "object" || value === null) return NONE;
  const { crashes, skipRestore } = value as Partial<RootCrashReload>;
  return {
    crashes: typeof crashes === "number" && crashes > 0 ? Math.floor(crashes) : 0,
    skipRestore: skipRestore === true,
  };
}

/**
 * The record the last reload left for this load. Read from `sessionStorage`
 * once per load and removed there, so a later reload by other means (or a
 * normal restart) starts clean. Never throws: an unreadable record counts as
 * none.
 */
export function carriedRootCrashReload(): RootCrashReload {
  if (carried) return carried;
  readAt = clock.monotonic();
  try {
    carried = parse(window.sessionStorage.getItem(ROOT_CRASH_RELOAD_KEY));
    window.sessionStorage.removeItem(ROOT_CRASH_RELOAD_KEY);
  } catch (err) {
    frontendLog("crash", `reading the root crash record failed: ${errorMessage(err)}`);
    carried = NONE;
  }
  return carried;
}

/**
 * How many times in a row the window has crashed, the current crash included.
 * A crash later than {@link ROOT_CRASH_LOOP_WINDOW_MS} after the load counts
 * as the first.
 */
export function rootCrashesInARow(): number {
  const { crashes } = carriedRootCrashReload();
  const soonAfterLoad = clock.monotonic() - readAt <= ROOT_CRASH_LOOP_WINDOW_MS;
  return (soonAfterLoad ? crashes : 0) + 1;
}

/** Whether this load was asked to start without reopening the tabs. */
export function skipRestoreThisLoad(): boolean {
  return carriedRootCrashReload().skipRestore;
}

/**
 * Reload the window from the root crash screen, carrying the crash count and,
 * for "Reload without reopening tabs", the request to skip the restore.
 *
 * @param crashes - Crashes in a row so far, the current one included.
 * @param skipRestore - Whether the next load skips the startup restore.
 */
export function reloadAfterRootCrash(crashes: number, skipRestore: boolean): void {
  try {
    const record: RootCrashReload = { crashes, skipRestore };
    window.sessionStorage.setItem(ROOT_CRASH_RELOAD_KEY, JSON.stringify(record));
  } catch (err) {
    frontendLog("crash", `saving the root crash record failed: ${errorMessage(err)}`);
  }
  window.location.reload();
}

/** Forget the record read by this load. Tests only. */
export function resetRootCrashReloadForTests(): void {
  carried = null;
}

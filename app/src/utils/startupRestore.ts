/**
 * What the startup restore did with the tabs from last time, and whether the
 * last run ended in a crash (#8573). App startup records the restore outcome;
 * the crash notice records the crash. The crash notice then says what happened
 * to the tabs, and the "Reopen your tabs" prompt says the crash was why they
 * closed. Kept in its own tiny store rather than the app store: it is set once
 * per start and read by two surfaces.
 *
 * Since #9369 startup itself finds out whether the last run crashed
 * ({@link detectCrashedLastTime}), before the restore mode runs: the answer no
 * longer depends on whether the crash notice is shown, and it is known before
 * the prompt renders.
 */

import { create } from "zustand";
import { acknowledgeCrashReports, getCrashReportNotice } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";

/** What startup did with the tabs from last time. */
export type StartupRestore =
  /** Restore mode "always": the tabs were reopened. */
  | { kind: "reopened"; tabCount: number }
  /** Restore mode "ask": the "Reopen your tabs" prompt is up. */
  | { kind: "asked"; tabCount: number }
  /** Restore mode "never": tabs were stored, but not reopened. */
  | { kind: "notReopened"; tabCount: number }
  /** Nothing to reopen (no stored tabs, or a workspace opened instead). */
  | { kind: "none" };

interface StartupRestoreState {
  /** The startup restore outcome, or `null` while startup is still deciding. */
  outcome: StartupRestore | null;
  /** Whether termiHub quit unexpectedly last time (a new local crash report). */
  crashedLastTime: boolean;
  /**
   * Whether the restore mode was "Always" but startup asked instead, because
   * the last run crashed (#9369): one of the reopened tabs may have caused it.
   */
  askedAfterCrash: boolean;
  /** Record what startup did with the tabs. */
  setOutcome: (outcome: StartupRestore) => void;
  /** Record whether the last run crashed. */
  setCrashedLastTime: (crashed: boolean) => void;
  /** Record that "Always" was turned into a question for this start. */
  setAskedAfterCrash: (asked: boolean) => void;
}

export const useStartupRestoreStore = create<StartupRestoreState>((set) => ({
  outcome: null,
  crashedLastTime: false,
  askedAfterCrash: false,
  setOutcome: (outcome) => set({ outcome }),
  setCrashedLastTime: (crashedLastTime) => set({ crashedLastTime }),
  setAskedAfterCrash: (askedAfterCrash) => set({ askedAfterCrash }),
}));

/**
 * Find out at startup whether termiHub quit unexpectedly last time, and record
 * it (#9369). A crash shows as a crash report not yet acknowledged.
 *
 * The crash notice acknowledges reports when the user closes it. With the
 * notice turned off nothing would, so one old crash would count on every
 * start: here the reports are acknowledged as soon as they are counted.
 *
 * Never throws: a failed check counts as no crash.
 *
 * @param noticeShown - Whether the crash notice is turned on.
 * @returns Whether the last run crashed.
 */
export async function detectCrashedLastTime(noticeShown: boolean): Promise<boolean> {
  let crashed = false;
  try {
    crashed = (await getCrashReportNotice()) != null;
    if (crashed && !noticeShown) await acknowledgeCrashReports();
  } catch (err) {
    frontendLog("crash_report", `startup crash check failed: ${errorMessage(err)}`);
  }
  useStartupRestoreStore.getState().setCrashedLastTime(crashed);
  return crashed;
}

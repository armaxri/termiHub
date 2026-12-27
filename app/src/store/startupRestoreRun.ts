/**
 * The startup restore of the tabs from last time, run once by the main window
 * (moved out of `App.tsx`, #8573). It applies the restore mode and records what
 * it did in {@link useStartupRestoreStore}, so the crash notice can say what
 * became of the tabs from before a crash.
 */

import { loadLastSession } from "@/services/lastSessionApi";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { currentSettingsView } from "@/store/settingsBridge";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { summarizeLastSession, type RestoreLastSessionMode } from "@/utils/restoreMode";
import { detectCrashedLastTime, useStartupRestoreStore } from "@/utils/startupRestore";
import { useAppStore } from "./appStore";

/**
 * How many launchable tabs the stored session holds: the count the "Reopen
 * your tabs" prompt shows. `0` when nothing is stored or it cannot be read.
 */
async function storedTabCount(): Promise<number> {
  try {
    const session = await loadLastSession();
    if (!session || session.tabGroups.length === 0) return 0;
    return (await summarizeLastSession(session, currentConnectionsView().connections)).tabCount;
  } catch (err) {
    frontendLog("workspace", `counting the stored tabs failed: ${errorMessage(err)}`);
    return 0;
  }
}

/**
 * Apply the restore mode at startup and record the outcome.
 *
 * - `never`: drop any stored session; record how many tabs were not reopened.
 * - `always`: reopen the stored tabs; record how many came back. After a crash
 *   it asks instead, for this start only (#9369): a reopened tab may have
 *   caused the crash, and reopening it silently could repeat it.
 * - `ask`: raise the "Reopen your tabs" prompt; record how many it offers.
 *
 * A workspace opened from the command line takes precedence over the last
 * session, so nothing is restored and the outcome is `none`.
 *
 * @param mode - The resolved restore mode.
 * @param handledByCli - Whether a command-line workspace was opened instead.
 */
export async function runStartupRestore(
  mode: RestoreLastSessionMode,
  handledByCli: boolean
): Promise<void> {
  const store = useAppStore.getState();
  const { setOutcome, setAskedAfterCrash } = useStartupRestoreStore.getState();
  // #9369: known before any mode runs, whether or not the crash notice is shown.
  const crashed = await detectCrashedLastTime(currentSettingsView().showCrashReportNotice ?? true);
  if (mode === "never") {
    // Never restore: drop any stale stored session from a previous run.
    const count = await storedTabCount();
    await store.clearLastSession();
    setOutcome(count > 0 ? { kind: "notReopened", tabCount: count } : { kind: "none" });
    return;
  }
  if (handledByCli) {
    setOutcome({ kind: "none" });
    return;
  }
  if (mode === "always" && !crashed) {
    const count = await storedTabCount();
    const reopened = (await store.restoreLastSession()) && count > 0;
    setOutcome(reopened ? { kind: "reopened", tabCount: count } : { kind: "none" });
    return;
  }
  // "ask", or "always" after a crash: raise the restore dialog when a session
  // is stored.
  if (mode === "always") setAskedAfterCrash(true);
  await store.promptRestore();
  const prompt = useAppStore.getState().restorePrompt;
  setOutcome(prompt ? { kind: "asked", tabCount: prompt.tabCount } : { kind: "none" });
}

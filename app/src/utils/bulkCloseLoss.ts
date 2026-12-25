/**
 * What a bulk close loses, and its wording (#8440, #8542). Every multi-tab
 * close (a tab group, a panel, other groups) and the layout-replace confirm (a
 * workspace launch) assess their tabs and build their body here, so they
 * count alike and read alike.
 *
 * It never reads the root store: the caller passes the maps it holds, so a
 * store slice can use it without importing the root store (#2881).
 */
import { joinWordsCapped, quoteName } from "@/utils/joinWords";
import { currentSettingsView } from "@/store/settingsBridge";
import { currentSessionView, effectiveExitedMap } from "@/store/sessionBridge";
import {
  dirtyEditorTabs,
  livenessEndsSession,
  tabSessionActivity,
  tabSessionLiveness,
} from "@/utils/tabLiveSession";
import { settingsAskBeforeClose, type TabCloseTrigger } from "@/utils/closeConfirm";
import type { ProbedActivity } from "@/utils/foregroundProbe";
import type { TerminalTab } from "@/types/terminal";

/** What closing a set of tabs at once would lose (see {@link assessTabsLoss}). */
export interface BulkCloseAssessment {
  liveCount: number;
  runningCount: number;
  dirtyCount: number;
  prompt: boolean;
}

/** The store maps {@link assessTabsLoss} reads. */
export interface BulkCloseMaps {
  terminalSpawnErrors: Record<string, string>;
  editorDirtyTabs: Readonly<Record<string, boolean>>;
}

/**
 * What closing `tabs` at once would lose, and whether that warrants a prompt.
 *
 * Live sessions prompt when the `closeLiveSessionConfirm` choice asks for a
 * close started by `trigger` (#5844) of at least one of them: with
 * `"running"`, only a session running a program (or whose activity is
 * unknown) asks, so a group of idle prompts closes at once (#6751). Unsaved
 * editors always prompt, matching the single-tab dirty guard, which has no
 * opt-out. `runningCount` (of `liveCount`) lets the dialog name running
 * programs apart from idle sessions. `probed` holds the local foreground
 * probe's answers for tabs whose marks cannot tell (#6804). A tab counts by
 * the one close rule (`tabSessionLiveness`, #8643): a connect still running
 * and a direct link reconnecting end nothing, an agent session reconnecting
 * counts as live with an unknown activity.
 */
export function assessTabsLoss(
  tabs: TerminalTab[],
  trigger: TabCloseTrigger,
  { terminalSpawnErrors, editorDirtyTabs }: BulkCloseMaps,
  probed?: ProbedActivity
): BulkCloseAssessment {
  const sessions = currentSessionView();
  const maps = {
    // Region-only exited map (#2625), read synchronously in an imperative handler.
    terminalExitedTabs: effectiveExitedMap(sessions),
    terminalSpawnErrors,
    // Connecting and reconnecting tabs count by the one close rule (#8643).
    sessions,
  };
  const settings = currentSettingsView();
  let liveCount = 0;
  let runningCount = 0;
  let confirmLive = false;
  for (const tab of tabs) {
    const liveness = tabSessionLiveness(tab, maps);
    if (!livenessEndsSession(liveness)) continue;
    const activity = tabSessionActivity(tab.id, liveness, probed).state;
    liveCount += 1;
    if (activity === "running") runningCount += 1;
    if (settingsAskBeforeClose(settings, trigger, activity)) confirmLive = true;
  }
  const dirtyCount = dirtyEditorTabs(tabs, editorDirtyTabs).length;
  return { liveCount, runningCount, dirtyCount, prompt: confirmLive || dirtyCount > 0 };
}

/**
 * The losses of a close: "stop N running programs", "end M live sessions",
 * "discard K unsaved editors", omitting a zero count. Running programs are
 * counted apart from the idle sessions (#6751), so a close that stops a build
 * reads differently from one that only ends idle prompts.
 *
 * With `dirtyNames` (#8542), the unsaved editors are named instead of counted:
 * "discard unsaved changes in “notes.md”", cut after a few names.
 */
export function lossParts(
  liveCount: number,
  dirtyCount: number,
  runningCount = 0,
  dirtyNames?: readonly string[]
): string[] {
  const parts: string[] = [];
  const running = Math.min(runningCount, liveCount);
  const otherLive = liveCount - running;
  if (running > 0) {
    parts.push(`stop ${running} running program${running === 1 ? "" : "s"}`);
  }
  if (otherLive > 0) {
    const other = running > 0 ? "other " : "";
    parts.push(`end ${otherLive} ${other}live session${otherLive === 1 ? "" : "s"}`);
  }
  if (dirtyNames && dirtyNames.length > 0) {
    parts.push(`discard unsaved changes in ${joinWordsCapped(dirtyNames.map(quoteName))}`);
  } else if (dirtyCount > 0) {
    parts.push(`discard ${dirtyCount} unsaved editor${dirtyCount === 1 ? "" : "s"}`);
  }
  return parts;
}

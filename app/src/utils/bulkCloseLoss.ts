/**
 * What a bulk close loses (#8440, #8542, #9148). Every multi-tab close (a tab
 * group, a panel, other groups, several tabs) and the layout-replace confirm
 * (a workspace launch) assess their tabs here, so they count alike, and take
 * their rows for the shared loss list from here, so they read alike.
 *
 * It never reads the root store: the caller passes the maps it holds, so a
 * store slice can use it without importing the root store (#2881).
 */
import { currentSettingsView } from "@/store/settingsBridge";
import { currentSessionView, effectiveExitedMap } from "@/store/sessionBridge";
import {
  dirtyEditorTabs,
  livenessEndsSession,
  tabSessionActivity,
  tabSessionLiveness,
  type LiveSessionMaps,
} from "@/utils/tabLiveSession";
import { settingsAskBeforeClose, type TabCloseTrigger } from "@/utils/closeConfirm";
import type { ProbedActivity } from "@/utils/foregroundProbe";
import type { TerminalTab } from "@/types/terminal";
import type { CloseLossRows, WindowCloseSessionRow } from "@/types/window";
import type { CommandActivity } from "@/services/commandMarks";
import { sessionActivity } from "@/utils/windowClose";
import { withPaneTransfer } from "@/utils/paneSessionTransfer";
import { currentWorkflowRunView } from "@/store/workflowRunBridge";
import { runningAutomationsOnTabs } from "@/utils/automationTabBadge";
import type { MacroPlaybackState } from "@/store/appStore";

/** What closing a set of tabs at once would lose (see {@link assessTabsLoss}). */
export interface BulkCloseAssessment {
  liveCount: number;
  /** Automations running in the tabs, which the close stops (#9028). */
  automationCount: number;
  runningCount: number;
  dirtyCount: number;
  prompt: boolean;
  /** The sessions that end and the editors discarded, for the shared loss list (#9148). */
  rows: CloseLossRows;
}

/** The store maps {@link assessTabsLoss} reads. */
export interface BulkCloseMaps {
  terminalSpawnErrors: Record<string, string>;
  /** Each remote desktop's state, so a live one counts (#9542); see `LiveSessionMaps`. */
  remoteDesktopStates?: LiveSessionMaps["remoteDesktopStates"];
  /** Each file browser's state, so a live one counts (#9550); see `LiveSessionMaps`. */
  fileBrowserTabStates?: LiveSessionMaps["fileBrowserTabStates"];
  editorDirtyTabs: Readonly<Record<string, boolean>>;
  /** Whether another window took the session over (#9027); see `CloseSessionMaps`. */
  isSessionWindowEvicted?: (sessionId: string | null | undefined) => boolean;
  /** The connects still starting here (#5112); see `CloseSessionMaps` (#9640). */
  startingConnects: Readonly<Record<string, unknown>>;
  /** The playback of typed keys, whose terminals count as running an automation (#9028). */
  macroPlayback?: MacroPlaybackState | null;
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
 * and a created session whose `connected` fold is still on its way (#9640)
 * count as live with an unknown activity, and a session another termiHub or
 * window took over keeps running there and is not counted (#9027).
 * `automationCount` counts the automations running in the tabs (#9028); any
 * of them prompts.
 */
export function assessTabsLoss(
  tabs: TerminalTab[],
  trigger: TabCloseTrigger,
  {
    terminalSpawnErrors,
    remoteDesktopStates,
    fileBrowserTabStates,
    editorDirtyTabs,
    isSessionWindowEvicted,
    startingConnects,
    macroPlayback,
  }: BulkCloseMaps,
  probed?: ProbedActivity
): BulkCloseAssessment {
  const sessions = currentSessionView();
  const maps = {
    // Region-only exited map (#2625), read synchronously in an imperative handler.
    terminalExitedTabs: effectiveExitedMap(sessions),
    terminalSpawnErrors,
    remoteDesktopStates,
    fileBrowserTabStates,
    // Connecting, reconnecting and taken-over tabs count by the one close
    // rule (#8643, #9027).
    sessions,
    isSessionWindowEvicted,
    // A created session still reading connecting counts as live (#9640).
    startingConnects,
  };
  const settings = currentSettingsView();
  let liveCount = 0;
  let runningCount = 0;
  let confirmLive = false;
  const sessionRows: WindowCloseSessionRow[] = [];
  for (const tab of tabs) {
    const liveness = tabSessionLiveness(tab, maps);
    if (!livenessEndsSession(liveness)) continue;
    const activity = tabSessionActivity(tab.id, liveness, probed);
    liveCount += 1;
    if (activity.state === "running") runningCount += 1;
    if (settingsAskBeforeClose(settings, trigger, activity.state)) confirmLive = true;
    sessionRows.push(endedSessionRow(tab, activity));
  }
  const dirty = dirtyEditorTabs(tabs, editorDirtyTabs);
  const dirtyCount = dirty.length;
  // A run stops with its tab (#9028): that asks whatever the close-confirm
  // choice, as a window close with a run does.
  const automationCount = runningAutomationsOnTabs(
    macroPlayback ?? null,
    currentWorkflowRunView().runs,
    tabs.map((tab) => tab.id)
  ).length;
  return {
    liveCount,
    automationCount,
    runningCount,
    dirtyCount,
    prompt: confirmLive || dirtyCount > 0 || automationCount > 0,
    rows: {
      sessions: sessionRows,
      editors: dirty.map((tab) => ({ tabId: tab.id, title: tab.title })),
    },
  };
}

/**
 * The loss list's row for a session a bulk close ends (#9148), with what runs
 * in it when known and the upload it stops in a pane session (#9557).
 */
export function endedSessionRow(
  tab: TerminalTab,
  activity?: CommandActivity
): WindowCloseSessionRow {
  return {
    tabId: tab.id,
    sessionId: tab.sessionId ?? null,
    title: tab.title,
    connectionType: tab.connectionType,
    contentType: tab.contentType,
    outcome: "terminate",
    ...(activity ? { activity: sessionActivity(activity) } : {}),
    ...withPaneTransfer(tab),
  };
}

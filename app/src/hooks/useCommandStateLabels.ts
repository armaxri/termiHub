import { useMemo } from "react";
import { getActiveTab, useAppStore, type AppState } from "@/store/appStore";
import { useProjectedBroadcast } from "@/store/useProjectedBroadcast";
import { useProjectedWorkflowRun } from "@/store/useProjectedWorkflowRun";
import { useSessionLoggingStore } from "@/store/sessionLoggingState";
import { activeTerminalRun } from "@/utils/automationTabBadge";
import { isPinned } from "@/utils/pinnedTabs";
import { commandStateLabels, type CommandToggleState } from "@/services/commandStateLabels";

/** The terminal a new recording starts in: the active terminal tab's title, or null. */
export function selectRunTarget(state: AppState): string | null {
  const tab = getActiveTab(state);
  return tab?.contentType === "terminal" ? tab.title || "Terminal" : null;
}

/**
 * The app state the toggle commands are named from (#8734): the palette, the
 * terminal toolbar's "…" menu and the tab menus all read it (#8735).
 */
export function useCommandToggleState(): CommandToggleState {
  const recording = useAppStore((s) => s.recording !== null);
  const runTarget = useAppStore(selectRunTarget);
  const activeTabId = useAppStore((s) => getActiveTab(s)?.id ?? null);
  const pinned = useAppStore((s) => {
    const tab = getActiveTab(s);
    return !!tab && isPinned(tab);
  });
  const activeSessionId = useAppStore((s) => {
    const tab = getActiveTab(s);
    return tab?.contentType === "terminal" ? (tab.sessionId ?? null) : null;
  });
  const maximized = useAppStore((s) => s.zoomedTabId !== null);
  const logging = useSessionLoggingStore(
    (s) => activeSessionId !== null && s.sessions.has(activeSessionId)
  );
  const { active: broadcasting, lastScope } = useProjectedBroadcast();
  const macroPlayback = useAppStore((s) => s.macroPlayback);
  const { workflowRuns } = useProjectedWorkflowRun();
  const runningAutomation =
    activeTerminalRun(macroPlayback, workflowRuns, activeTabId)?.chipLabel ?? null;
  return useMemo(
    () => ({
      recording,
      runTarget,
      broadcasting,
      lastBroadcastScope: lastScope,
      logging,
      runningAutomation,
      pinned,
      maximized,
    }),
    [recording, runTarget, broadcasting, lastScope, logging, runningAutomation, pinned, maximized]
  );
}

/**
 * Each toggle command's label now (#8734), keyed by its keybinding action id:
 * what Enter does in the app's current state. Recomputed as that state changes.
 */
export function useCommandStateLabels(): Readonly<Record<string, string>> {
  const state = useCommandToggleState();
  return useMemo(() => commandStateLabels(state), [state]);
}

import { useMemo } from "react";
import { getActiveTab, useAppStore } from "@/store/appStore";
import { useProjectedBroadcast } from "@/store/useProjectedBroadcast";
import { useProjectedWorkflowRun } from "@/store/useProjectedWorkflowRun";
import { useSessionLoggingStore } from "@/store/sessionLoggingState";
import { activeTerminalRun } from "@/utils/automationTabBadge";
import { isPinned } from "@/utils/pinnedTabs";
import { commandStateLabels } from "@/services/commandStateLabels";

/**
 * Each toggle command's label now (#8734), keyed by its keybinding action id:
 * what Enter does in the app's current state. Recomputed as that state changes.
 */
export function useCommandStateLabels(): Readonly<Record<string, string>> {
  const recording = useAppStore((s) => s.recording !== null);
  const runTarget = useAppStore((s) => {
    const tab = getActiveTab(s);
    return tab?.contentType === "terminal" ? tab.title || "Terminal" : null;
  });
  const activeTabId = useAppStore((s) => getActiveTab(s)?.id ?? null);
  const pinned = useAppStore((s) => {
    const tab = getActiveTab(s);
    return !!tab && isPinned(tab);
  });
  const activeSessionId = useAppStore((s) => {
    const tab = getActiveTab(s);
    return tab?.contentType === "terminal" ? (tab.sessionId ?? null) : null;
  });
  const logging = useSessionLoggingStore(
    (s) => activeSessionId !== null && s.sessions.has(activeSessionId)
  );
  const { active: broadcasting, lastScope } = useProjectedBroadcast();
  const macroPlayback = useAppStore((s) => s.macroPlayback);
  const { workflowRuns } = useProjectedWorkflowRun();
  const runningAutomation =
    activeTerminalRun(macroPlayback, workflowRuns, activeTabId)?.chipLabel ?? null;
  return useMemo(
    () =>
      commandStateLabels({
        recording,
        runTarget,
        broadcasting,
        lastBroadcastScope: lastScope,
        logging,
        runningAutomation,
        pinned,
      }),
    [recording, runTarget, broadcasting, lastScope, logging, runningAutomation, pinned]
  );
}

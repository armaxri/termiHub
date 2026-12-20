import { useMemo } from "react";
import { useAppStore } from "@/store/appStore";
import { useAwaitingFirstPromptTabs } from "@/store/shellPromptStore";
import { useProjectedSessionLifecycleMaps, type TerminalEnd } from "@/store/useSessionLifecycle";
import type { TabStatusMaps } from "@/utils/tabStatus";
import { processExitedTabMap, sessionEndKindMap } from "./processExitedTabs";

/** The maps a terminal tab's status mark is derived from, and each tab's end. */
export interface TerminalTabStatusSources {
  /** Pass to `deriveTabStatus` with a tab id for the tab's mark. */
  maps: TabStatusMaps;
  /** How each ended tab ended (its exit and cause), keyed by tab id. */
  terminalEnds: Readonly<Record<string, TerminalEnd>>;
}

/**
 * The one source of a terminal tab's status mark: the tab strip and the agent
 * sidebar's session rows (#7498) both derive it from these maps, so a row
 * shows the mark its tab shows (a spinner while it waits for a device, a stop
 * sign once its process exited).
 */
export function useTerminalTabStatusMaps(): TerminalTabStatusSources {
  // Shells with integration on stay "starting" until their first prompt (#5891).
  const terminalAwaitingFirstPrompt = useAwaitingFirstPromptTabs();
  // Render cut (#2205 PR-A / #2625): the session-lifecycle maps (connecting /
  // reconnecting / disconnect errors / exited) are sourced purely from the
  // projected region; only spawn errors stay on appStore (not part of the region).
  const {
    terminalConnecting,
    terminalReconnectingTabs,
    terminalDisconnectErrors,
    terminalSessionLost,
    terminalEvicted,
    terminalPluginExits,
    terminalExitedTabs,
    terminalEnds,
  } = useProjectedSessionLifecycleMaps();
  // Each ended tab's kind of end, the one the session-end strip names (#8279):
  // the tab's mark draws the strip's icon for it. A process that exited shows
  // a neutral stop marker, not a dropped link's mark (#5955); the agent
  // sidebar and the background count read the same answer (#7495).
  const terminalEndKinds = useMemo(
    () => sessionEndKindMap(terminalExitedTabs, terminalEnds),
    [terminalEnds, terminalExitedTabs]
  );
  const terminalProcessExited = useMemo(
    () => processExitedTabMap(terminalExitedTabs, terminalEnds, terminalEndKinds),
    [terminalEnds, terminalExitedTabs, terminalEndKinds]
  );
  const terminalSpawnErrors = useAppStore((s) => s.terminalSpawnErrors);
  const maps = useMemo<TabStatusMaps>(
    () => ({
      terminalConnecting,
      terminalReconnectingTabs,
      terminalSpawnErrors,
      terminalDisconnectErrors,
      terminalExitedTabs,
      terminalSessionLost,
      terminalEvicted,
      terminalPluginExits,
      terminalAwaitingFirstPrompt,
      terminalProcessExited,
      terminalEndKinds,
    }),
    [
      terminalConnecting,
      terminalReconnectingTabs,
      terminalSpawnErrors,
      terminalDisconnectErrors,
      terminalExitedTabs,
      terminalSessionLost,
      terminalEvicted,
      terminalPluginExits,
      terminalAwaitingFirstPrompt,
      terminalProcessExited,
      terminalEndKinds,
    ]
  );
  return { maps, terminalEnds };
}

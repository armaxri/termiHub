import { useCallback } from "react";
import { useAppStore } from "@/store/appStore";
import { useTerminalTabStatusMaps } from "@/components/Terminal/useTerminalTabStatusMaps";
import type { TerminalTab } from "@/types/terminal";
import { deriveTabStatus, remoteDesktopTabStatus, type TabStatus } from "@/utils/tabStatus";

/**
 * An open tab's status mark in the palette (#7930), from the maps the tab
 * strip reads: a terminal's connection state, a remote desktop's session
 * state; `undefined` for a tab with no session (an editor, Settings).
 */
export function useOpenTabStatus(): (tab: TerminalTab) => TabStatus | undefined {
  const { maps } = useTerminalTabStatusMaps();
  const remoteDesktopStates = useAppStore((s) => s.remoteDesktopStates);
  return useCallback(
    (tab: TerminalTab) => {
      if (tab.contentType === "remote-desktop") {
        return remoteDesktopTabStatus(remoteDesktopStates[tab.id]);
      }
      return tab.contentType === "terminal" ? deriveTabStatus(maps, tab.id) : undefined;
    },
    [maps, remoteDesktopStates]
  );
}

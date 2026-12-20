import { useCallback } from "react";
import { useAppStore } from "@/store/appStore";
import { useTerminalTabStatusMaps } from "@/components/Terminal/useTerminalTabStatusMaps";
import type { TerminalTab } from "@/types/terminal";
import {
  deriveTabEndKind,
  deriveTabStatus,
  remoteDesktopTabEndKind,
  remoteDesktopTabStatus,
  type TabMark,
} from "@/utils/tabStatus";

/**
 * An open tab's status mark in the palette (#7930), from the maps the tab
 * strip reads: a terminal's connection state, a remote desktop's session
 * state, with an ended session's kind of end so its mark draws the icon the
 * strip draws (#8279); `undefined` for a tab with no session (an editor,
 * Settings).
 */
export function useOpenTabStatus(): (tab: TerminalTab) => TabMark | undefined {
  const { maps } = useTerminalTabStatusMaps();
  const remoteDesktopStates = useAppStore((s) => s.remoteDesktopStates);
  return useCallback(
    (tab: TerminalTab) => {
      if (tab.contentType === "remote-desktop") {
        const state = remoteDesktopStates[tab.id];
        const status = remoteDesktopTabStatus(state);
        return status ? { status, endKind: remoteDesktopTabEndKind(state) } : undefined;
      }
      if (tab.contentType !== "terminal") return undefined;
      return {
        status: deriveTabStatus(maps, tab.id),
        endKind: deriveTabEndKind(maps, tab.id),
      };
    },
    [maps, remoteDesktopStates]
  );
}

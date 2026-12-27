import { useCallback } from "react";
import { useAppStore } from "@/store/appStore";
import { useTerminalTabStatusMaps } from "@/components/Terminal/useTerminalTabStatusMaps";
import type { TerminalTab } from "@/types/terminal";
import {
  deriveTabMark,
  fileBrowserTabEndKind,
  fileBrowserTabStatus,
  remoteDesktopTabEndKind,
  remoteDesktopTabStatus,
  type TabMark,
} from "@/utils/tabStatus";

/**
 * An open tab's status mark in the palette (#7930), from the maps the tab
 * strip reads: a terminal's connection state, a remote desktop's or a file
 * browser's (#9550) session state, with an ended session's kind of end so its mark draws the icon the
 * strip draws (#8279), and the strip's name for it, so a crashed plugin's tab
 * reads its crash strip's heading (#8288); `undefined` for a tab with no session (an editor,
 * Settings).
 */
export function useOpenTabStatus(): (tab: TerminalTab) => TabMark | undefined {
  const { maps } = useTerminalTabStatusMaps();
  const remoteDesktopStates = useAppStore((s) => s.remoteDesktopStates);
  const fileBrowserTabStates = useAppStore((s) => s.fileBrowserTabStates);
  return useCallback(
    (tab: TerminalTab) => {
      if (tab.contentType === "remote-desktop") {
        const state = remoteDesktopStates[tab.id];
        const status = remoteDesktopTabStatus(state);
        return status ? { status, endKind: remoteDesktopTabEndKind(state) } : undefined;
      }
      if (tab.contentType === "file-browser") {
        const state = fileBrowserTabStates[tab.id];
        const status = fileBrowserTabStatus(state);
        return status ? { status, endKind: fileBrowserTabEndKind(state) } : undefined;
      }
      if (tab.contentType !== "terminal") return undefined;
      return deriveTabMark(maps, tab.id);
    },
    [maps, remoteDesktopStates, fileBrowserTabStates]
  );
}

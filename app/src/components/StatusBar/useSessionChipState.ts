import { useAppStore, getActiveTab } from "@/store/appStore";
import { useTerminalTabStatusMaps } from "@/components/Terminal/useTerminalTabStatusMaps";
import { deriveTabMark, remoteDesktopTabMark } from "@/utils/tabStatus";
import { sessionChipStateWord } from "@/utils/sessionChipState";

/**
 * The state word of the active tab's session chip (#9387), from the same maps
 * and marks as its tab: "Reconnecting", "Waiting for <device>", "Session
 * ended", "Process exited"… `undefined` while the session is live, and for a
 * tab with no session. Every session chip reads it, so they all say a down
 * session the same way.
 */
export function useActiveSessionChipState(): string | undefined {
  const { maps } = useTerminalTabStatusMaps();
  const terminalTabId = useAppStore((s) => {
    const tab = getActiveTab(s);
    return tab?.contentType === "terminal" ? tab.id : undefined;
  });
  const remoteDesktopState = useAppStore((s) => {
    const tab = getActiveTab(s);
    return tab?.contentType === "remote-desktop" ? s.remoteDesktopStates[tab.id] : undefined;
  });
  if (terminalTabId) return sessionChipStateWord(deriveTabMark(maps, terminalTabId));
  return sessionChipStateWord(remoteDesktopTabMark(remoteDesktopState));
}

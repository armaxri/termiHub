import { useCallback } from "react";

import {
  remoteLinkFromLifecycle,
  type RemoteLink,
} from "@/components/FileEditor/remoteEditorSafety";
import { useAppStore } from "@/store/appStore";
import { useProjectedSessionLifecycle } from "@/store/useSessionLifecycle";

/** A session's link state and the way to bring it back. */
export interface SessionLink {
  /** The live link state of the session. */
  link: RemoteLink;
  /**
   * Reconnect the session, the same action as the terminal's session-end
   * Reconnect (#8314). `null` while the link is up or reconnecting, when
   * there is no owning tab to reconnect, and when its live session is lost
   * for good (the terminal offers a new shell there instead).
   */
  reconnect: (() => void) | null;
  /**
   * The live session is lost for good (#8996): the link is down and cannot be
   * reconnected, so a surface names the terminal's own next step instead.
   */
  lost: boolean;
  /**
   * Start a new shell in the owning tab, the terminal's session-lost action
   * (#2512, #8996). Set only while {@link lost}.
   */
  startNewShell: (() => void) | null;
}

/**
 * The live link state of the session owned by the tab `ownerTabId`, read from
 * that tab's projected session lifecycle, and its Reconnect. The remote file
 * editor (#7097, #8314) and the sidebar file browser (#8930) both read it, so
 * a dropped session looks and recovers the same in both. No owner, or an
 * owner without a lifecycle record, is always `up`.
 */
export function useSessionLink(ownerTabId: string | null): SessionLink {
  const reconnectTerminal = useAppStore((s) => s.reconnectTerminal);
  const startFreshShellForTab = useAppStore((s) => s.startFreshShellForTab);
  // An empty id subscribes to nothing: no record, so the link reads as up.
  const lifecycle = useProjectedSessionLifecycle(ownerTabId ?? "");
  const link = ownerTabId ? remoteLinkFromLifecycle(lifecycle) : "up";
  const down = ownerTabId !== null && (link === "failed" || link === "ended");
  const lost = down && Boolean(lifecycle.sessionLost);
  const reconnect = useCallback(() => {
    if (ownerTabId) reconnectTerminal(ownerTabId);
  }, [ownerTabId, reconnectTerminal]);
  const startNewShell = useCallback(() => {
    if (ownerTabId) startFreshShellForTab(ownerTabId);
  }, [ownerTabId, startFreshShellForTab]);
  return {
    link,
    reconnect: down && !lost ? reconnect : null,
    lost,
    startNewShell: lost ? startNewShell : null,
  };
}

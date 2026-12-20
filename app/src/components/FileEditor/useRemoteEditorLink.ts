import { useCallback } from "react";

import { useAppStore } from "@/store/appStore";
import { collectLiveTabs } from "@/store/layoutHelpers";
import { getLayoutTabGroups } from "@/store/layoutSelectors";
import { useProjectedSessionLifecycle } from "@/store/useSessionLifecycle";
import type { EditorTabMeta } from "@/types/terminal";
import { getAllLeaves } from "@/utils/panelTree";

import { remoteLinkFromLifecycle, type RemoteLink } from "./remoteEditorSafety";

const SESSION_KEY_PREFIX = "session:";

/**
 * The id of the tab that owns a remote editor tab's session: the reconnect-stable
 * `session:<tabId>` key, or else the live tab holding the same session id.
 * `null` for local tabs and when no owner is found.
 */
function owningTabId(
  meta: Pick<EditorTabMeta, "isRemote" | "sessionBrowser" | "sessionKey">,
  liveSessionOwner: string | null
): string | null {
  if (!meta.isRemote || !meta.sessionBrowser) return null;
  if (meta.sessionKey?.startsWith(SESSION_KEY_PREFIX)) {
    return meta.sessionKey.slice(SESSION_KEY_PREFIX.length) || null;
  }
  return liveSessionOwner;
}

/** The id of the tab owning a remote editor tab's session, or `null`. */
function useOwningTabId(
  meta: Pick<EditorTabMeta, "isRemote" | "sessionBrowser" | "sessionKey">
): string | null {
  const sessionId = meta.sessionBrowser?.sessionId;
  const liveSessionOwner = useAppStore((s) =>
    sessionId && !meta.sessionKey
      ? (collectLiveTabs(s).find((t) => t.sessionId === sessionId)?.id ?? null)
      : null
  );
  return owningTabId(meta, liveSessionOwner);
}

/** A remote editor tab's link state and the way to bring it back. */
export interface RemoteEditorLink {
  /** The live link state of the tab's session. */
  link: RemoteLink;
  /**
   * Reconnect the owning session, the same action as the terminal's
   * session-end Reconnect (#8314). `null` while the link is up or
   * reconnecting, and when there is no owning session to reconnect or its live
   * session is lost for good (the terminal offers a new shell there instead).
   */
  reconnect: (() => void) | null;
}

/**
 * The live link state of a remote editor tab's session (#7097), read from the
 * owning tab's projected session lifecycle, and its Reconnect (#8314). Local
 * tabs and tabs whose owner has no lifecycle record are always `up`.
 */
export function useRemoteEditorLink(
  meta: Pick<EditorTabMeta, "isRemote" | "sessionBrowser" | "sessionKey">
): RemoteEditorLink {
  const owner = useOwningTabId(meta);
  const reconnectTerminal = useAppStore((s) => s.reconnectTerminal);
  // An empty id subscribes to nothing: no record, so the link reads as up.
  const lifecycle = useProjectedSessionLifecycle(owner ?? "");
  const link = owner ? remoteLinkFromLifecycle(lifecycle) : "up";
  const canReconnect =
    owner !== null && (link === "failed" || link === "ended") && !lifecycle.sessionLost;
  const reconnect = useCallback(() => {
    if (owner) reconnectTerminal(owner);
  }, [owner, reconnectTerminal]);
  return { link, reconnect: canReconnect ? reconnect : null };
}

/** The panel that holds `tabId`, for closing it from inside its content. */
export function panelIdOfTab(tabId: string): string | null {
  for (const group of getLayoutTabGroups()) {
    for (const leaf of getAllLeaves(group.rootPanel)) {
      if (leaf.tabs.some((tab) => tab.id === tabId)) return leaf.id;
    }
  }
  return null;
}

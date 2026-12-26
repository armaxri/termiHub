import { useSessionLink, type SessionLink } from "@/hooks/useSessionLink";
import { useAppStore } from "@/store/appStore";
import { collectLiveTabs } from "@/store/layoutHelpers";
import { getLayoutTabGroups } from "@/store/layoutSelectors";
import type { EditorTabMeta } from "@/types/terminal";
import { getAllLeaves } from "@/utils/panelTree";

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
export type RemoteEditorLink = SessionLink;

/**
 * The live link state of a remote editor tab's session (#7097), read from the
 * owning tab's projected session lifecycle, and its Reconnect (#8314), or its
 * Start new shell once the session is lost for good (#9004). Local
 * tabs and tabs whose owner has no lifecycle record are always `up`. The
 * shared {@link useSessionLink} does the reading.
 */
export function useRemoteEditorLink(
  meta: Pick<EditorTabMeta, "isRemote" | "sessionBrowser" | "sessionKey">
): RemoteEditorLink {
  return useSessionLink(useOwningTabId(meta));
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

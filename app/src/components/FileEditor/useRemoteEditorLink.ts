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

/**
 * The live link state of a remote editor tab's session (#7097), read from the
 * owning tab's projected session lifecycle. Local tabs and tabs whose owner has
 * no lifecycle record are always `up`.
 */
export function useRemoteEditorLink(
  meta: Pick<EditorTabMeta, "isRemote" | "sessionBrowser" | "sessionKey">
): RemoteLink {
  const sessionId = meta.sessionBrowser?.sessionId;
  const liveSessionOwner = useAppStore((s) =>
    sessionId && !meta.sessionKey
      ? (collectLiveTabs(s).find((t) => t.sessionId === sessionId)?.id ?? null)
      : null
  );
  const owner = owningTabId(meta, liveSessionOwner);
  // An empty id subscribes to nothing: no record, so the link reads as up.
  const lifecycle = useProjectedSessionLifecycle(owner ?? "");
  return owner ? remoteLinkFromLifecycle(lifecycle) : "up";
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

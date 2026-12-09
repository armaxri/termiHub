/**
 * Reopening a restored remote file's editor tab (#7070).
 *
 * A remote editor tab is saved by its saved connection and remote path, never
 * by its content. After a restart its session does not exist yet, so the tab
 * comes back waiting (`editorMeta.connectionId` set, no `sessionBrowser`). The
 * restored terminal of that connection connects on its own, a restored file
 * browser connects when it is shown (#7057), or the user connects from the
 * tab; once a session of the connection is connected the tab is bound to it
 * and the editor loads the file. A file that no longer exists on the remote is
 * named in the restore notice and its tab closed, never opened empty.
 */

import { sessionStat } from "@/services/api";
import type { EditorTabMeta, TerminalTab } from "@/types/terminal";
import { fileOpFailureKind } from "@/utils/fileOpError";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { findLeafByTab } from "@/utils/panelTree";
import { useAppStore } from "./appStore";
import { collectLiveTabs, getComposedLayout, patchTabContentEntry } from "./layoutHelpers";
import { announceSkippedRestoreTabs } from "./restoredLayout";
import { currentSessionView, type ProjectedSessionLifecycle } from "./sessionBridge";

/** Whether an editor tab is a restored remote file waiting for its connection. */
export function isWaitingRemoteEditor(meta: EditorTabMeta | undefined): meta is EditorTabMeta & {
  connectionId: string;
} {
  return !!meta && meta.isRemote && !meta.sessionBrowser && !!meta.connectionId && !meta.scratch;
}

/**
 * The tab holding a connected session of `connectionId`, or `null`. A terminal
 * counts once its lifecycle says `connected`; a file-browser tab, which has no
 * lifecycle record, once it holds a session.
 */
export function connectedSessionTab<
  T extends Pick<TerminalTab, "id" | "connectionId" | "sessionId" | "contentType">,
>(
  connectionId: string,
  tabs: readonly T[],
  sessions: Readonly<Record<string, ProjectedSessionLifecycle>>
): (T & { sessionId: string }) | null {
  for (const tab of tabs) {
    if (tab.connectionId !== connectionId || !tab.sessionId) continue;
    if (tab.contentType !== "terminal" && tab.contentType !== "file-browser") continue;
    const life = sessions[tab.id];
    const connected = life ? life.status === "connected" : tab.contentType === "file-browser";
    if (connected) return tab as T & { sessionId: string };
  }
  return null;
}

/** What {@link bindRestoredRemoteEditor} did. */
export type RemoteEditorBindResult = "bound" | "waiting" | "missing";

/** Tabs whose bind is running, so a re-render does not start a second one. */
const binding = new Set<string>();

/**
 * Bind a waiting restored remote editor tab to a connected session of its
 * connection, so the editor loads the file. `"waiting"` while no session is
 * connected; `"missing"` when the file no longer exists (the tab is closed and
 * named in the restore notice).
 */
export async function bindRestoredRemoteEditor(tabId: string): Promise<RemoteEditorBindResult> {
  if (binding.has(tabId)) return "waiting";
  const state = useAppStore.getState();
  const tab = state.tabContent[tabId];
  const meta = tab?.editorMeta;
  if (!isWaitingRemoteEditor(meta)) return "bound";
  const owner = connectedSessionTab(
    meta.connectionId,
    collectLiveTabs(state),
    currentSessionView()
  );
  if (!owner) return "waiting";
  binding.add(tabId);
  try {
    try {
      await sessionStat(owner.sessionId, meta.filePath);
    } catch (err) {
      if (fileOpFailureKind(err) === "not_found") {
        closeMissing(tabId, tab.title);
        return "missing";
      }
      // Any other failure is the editor's to show once it tries to read.
      frontendLog("workspace", `restored editor ${tabId}: stat failed: ${errorMessage(err)}`);
    }
    useAppStore.setState((raw) => {
      const current = raw.tabContent[tabId]?.editorMeta;
      if (!isWaitingRemoteEditor(current)) return raw;
      return {
        tabContent: patchTabContentEntry(raw.tabContent, tabId, {
          editorMeta: {
            ...current,
            sessionBrowser: { sessionId: owner.sessionId, connectionType: owner.connectionType },
            sessionKey: `session:${owner.id}`,
          },
        }),
      };
    });
    return "bound";
  } finally {
    binding.delete(tabId);
  }
}

/** Close a restored editor whose remote file is gone, and say so. */
function closeMissing(tabId: string, title: string): void {
  const state = useAppStore.getState();
  const leaf = findLeafByTab(getComposedLayout(state).rootPanel, tabId);
  if (leaf) state.closeTab(tabId, leaf.id);
  announceSkippedRestoreTabs([{ title, reason: "the file no longer exists" }]);
}

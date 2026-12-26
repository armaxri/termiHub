/**
 * Show a tab in whichever window holds it (#8683).
 *
 * The command palette's "Open tabs", a saved connection open in another window
 * and the Open Connections window chip all come here: a tab of this window is
 * shown at once, a tab of another window is asked for with a window-to-window
 * "show tab" request and its window is brought to the front with the shared
 * {@link focusWindowWithToast}, so a failure looks the same everywhere.
 */
import { emit } from "@tauri-apps/api/event";
import { useAppStore } from "@/store/appStore";
import { getComposedLayout } from "@/store/layoutHelpers";
import { currentConnectionsView } from "@/store/connectionsBridge";
import type { OpenTabPlace } from "@/store/openTabPlaces";
import {
  otherWindowEditorOf,
  resolveShowTab,
  type EditorFileTarget,
  type ShowTabTarget,
} from "@/store/otherWindowTabs";
import {
  isEditorOfFile,
  resolveEditorConnectionId,
  resolveEditorSessionKey,
} from "@/store/tabQueries";
import { collectWindowLayouts } from "@/services/api";
import type { EditorSessionRef, TerminalTab } from "@/types/terminal";
import {
  editorRevealKey,
  requestEditorReveal,
  type EditorRevealTarget,
} from "@/components/FileEditor/editorReveal";
import { getAllLeaves } from "@/utils/panelTree";
import { errorMessage } from "@/utils/errorMessage";
import { focusWindowWithToast } from "@/utils/focusWindowWithToast";
import { frontendLog } from "@/utils/frontendLog";
import { showTerminal } from "@/utils/showTerminal";

/** Window-to-window event: the window `label` shows the tab `target` names. */
export const SHOW_TAB_EVENT = "window-show-tab";

/** The payload of {@link SHOW_TAB_EVENT}. */
export interface ShowTabRequest {
  label: string;
  target: ShowTabTarget;
}

/**
 * Ask window `label` to show the tab `target` names, then bring that window to
 * the front. The window still comes to the front when the request cannot be
 * sent or the tab is gone.
 */
export async function showTabInWindow(label: string, target: ShowTabTarget): Promise<void> {
  try {
    const request: ShowTabRequest = { label, target };
    await Promise.resolve().then(() => emit(SHOW_TAB_EVENT, request));
  } catch (err) {
    frontendLog("multi_window", `show-tab request to ${label} failed: ${errorMessage(err)}`);
  }
  await focusWindowWithToast(label);
}

/** Show an open tab, in this window or the other window that holds it. */
export function showTabPlace(place: OpenTabPlace): void {
  if (place.window) void showTabInWindow(place.window.label, place.window.target);
  else showTerminal(place.tab.id);
}

/** Answer a show-tab request meant for this window; ignore the rest. */
export function handleShowTabRequest(request: ShowTabRequest): void {
  const state = useAppStore.getState();
  if (request.label !== state.windowLabel) return;
  const tabId = resolveShowTab(
    getComposedLayout(state),
    request.target,
    currentConnectionsView().connections
  );
  if (!tabId) {
    frontendLog("multi_window", "show-tab request: the tab is no longer open here");
    return;
  }
  if ("editor" in request.target && request.target.reveal) {
    const meta = tabById(tabId)?.editorMeta;
    if (meta) {
      requestEditorReveal(
        editorRevealKey(meta.filePath, meta.sessionBrowser?.sessionId),
        request.target.reveal
      );
    }
  }
  showTerminal(tabId);
}

/** The tab `tabId` of this window, in any tab group. */
function tabById(tabId: string): TerminalTab | undefined {
  const layout = getComposedLayout(useAppStore.getState());
  return layout.tabGroups
    .flatMap((group) =>
      getAllLeaves(group.id === layout.activeTabGroupId ? layout.rootPanel : group.rootPanel)
    )
    .flatMap((leaf) => leaf.tabs)
    .find((t) => t.id === tabId);
}

/** Whether this window already has an editor of the file, in any tab group. */
function editorOpenHere(
  filePath: string,
  isRemote: boolean,
  sessionBrowser: EditorSessionRef | undefined
): boolean {
  const layout = getComposedLayout(useAppStore.getState());
  const sessionKey = resolveEditorSessionKey(layout, isRemote, sessionBrowser);
  const connectionId = resolveEditorConnectionId(layout, isRemote, sessionBrowser);
  return layout.tabGroups.some((group) =>
    getAllLeaves(group.id === layout.activeTabGroupId ? layout.rootPanel : group.rootPanel).some(
      (leaf) =>
        leaf.tabs.some((t) => isEditorOfFile(t, filePath, isRemote, sessionKey, connectionId))
    )
  );
}

/**
 * Open a file in an editor, going to its open editor instead of opening a
 * second one (#9229): this window's editor, in any tab group, is shown by
 * {@link AppState.openEditorTab}; another window's is shown there with a
 * show-tab request, the way the palette shows a tab of another window
 * (#8683). Otherwise a new editor opens here. A remote file is the same file
 * only on the same saved connection, so a remote file of a session that is not
 * a saved connection opens here (#9257). When the other windows cannot be
 * read, the file opens here.
 *
 * `reveal` puts the cursor on a line (a terminal path link, #9257): in the
 * editor that opens here, or in the other window's editor with the request.
 */
export async function openEditorFile(
  filePath: string,
  isRemote: boolean,
  permissions?: string | null,
  sessionBrowser?: EditorSessionRef,
  reveal?: EditorRevealTarget
): Promise<void> {
  const open = () => {
    if (reveal) requestEditorReveal(editorRevealKey(filePath, sessionBrowser?.sessionId), reveal);
    useAppStore.getState().openEditorTab(filePath, isRemote, permissions, sessionBrowser);
  };
  if (editorOpenHere(filePath, isRemote, sessionBrowser)) return open();
  const state = useAppStore.getState();
  const target: EditorFileTarget = {
    filePath,
    isRemote,
    ...(isRemote
      ? {
          connectionId: resolveEditorConnectionId(
            getComposedLayout(state),
            isRemote,
            sessionBrowser
          ),
        }
      : {}),
  };
  let place: OpenTabPlace | null = null;
  if (!isRemote || target.connectionId) {
    try {
      const reports = await collectWindowLayouts();
      place = otherWindowEditorOf(
        reports ?? [],
        state.windowLabel,
        currentConnectionsView().connections,
        state.defaultShell,
        target
      );
    } catch (err) {
      frontendLog("multi_window", `other windows' editors unavailable: ${errorMessage(err)}`);
    }
  }
  if (place?.window) {
    await showTabInWindow(place.window.label, { editor: target, ...(reveal ? { reveal } : {}) });
    return;
  }
  open();
}

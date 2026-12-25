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
import { resolveShowTab, type ShowTabTarget } from "@/store/otherWindowTabs";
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
  if (tabId) showTerminal(tabId);
  else frontendLog("multi_window", "show-tab request: the tab is no longer open here");
}

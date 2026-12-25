/**
 * What follows a tab that left this window through "Move to window" (#8682).
 *
 * Every gesture that moves one tab to another window — the tab menu's
 * "Move to window ▸", the command palette and a drag onto another window —
 * goes through `moveTabToWindow`, which ends here, so they all behave alike:
 *
 * - the destination window is brought to the front (the moved tab is already
 *   its active tab, see `hydrateHandoffTab`);
 * - a secondary window the move left without tabs closes through its normal
 *   close path. The main window never closes this way.
 */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { MAIN_WINDOW_LABEL, type MoveWindowTarget } from "@/types/window";
import { errorMessage } from "@/utils/errorMessage";
import { focusWindowWithToast } from "@/utils/focusWindowWithToast";
import { frontendLog } from "@/utils/frontendLog";
import { windowDisplayName } from "@/utils/windowPicker";
import type { AppState } from "./appStore";
import { collectWindowTabs } from "./layoutHelpers";
import { currentWindowLabel } from "./windowHelpers";

/**
 * The destination as the failure toast words it: "Window 2", "a new window".
 * App-given window titles, not a user's names, so they are not quoted.
 */
export function describeMoveTarget(target: MoveWindowTarget): string {
  return target.kind === "new" ? "a new window" : windowDisplayName(target.label);
}

/**
 * Whether a successful move leaves this window to close: it is a secondary
 * window and holds no tab any more.
 */
export function closesEmptiedWindow(windowLabel: string, tabsLeft: number): boolean {
  return windowLabel !== MAIN_WINDOW_LABEL && tabsLeft === 0;
}

/**
 * Finish a successful move: focus an existing destination, then close this
 * window if the move emptied a secondary window.
 */
export async function finishTabMove(get: () => AppState, target: MoveWindowTarget): Promise<void> {
  // A new window takes the focus as it opens; an existing one is raised.
  if (target.kind === "existing") await focusWindowWithToast(target.label);
  if (!closesEmptiedWindow(currentWindowLabel(), collectWindowTabs(get()).length)) return;
  try {
    // The normal close path: an empty window closes without a prompt.
    await getCurrentWindow().close();
  } catch (err) {
    frontendLog("multi_window", `closing the emptied window failed: ${errorMessage(err)}`);
  }
}

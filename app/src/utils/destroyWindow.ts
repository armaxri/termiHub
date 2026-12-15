/**
 * Destroying a window without racing WebKit's layer-tree commits (#6368).
 *
 * On macOS the UI process crashed (`SIGSEGV` in
 * `WebKit::RemoteLayerTreeDrawingAreaProxy::commitLayerTree`) when a window
 * was destroyed right after its page changed: the close dialog unmounts and
 * the window is destroyed in the same task, so the web process's commit of
 * that last render was still in flight and reached a drawing area that the
 * destroy had already torn down. It is a system WebKit teardown race, so the
 * app sequences around it:
 *
 * 1. **hide** the window — a page that is not visible stops producing
 *    rendering updates, so no new commit starts;
 * 2. **settle** for a short while — a commit already on its way is handled
 *    while the window and its drawing area still exist;
 * 3. **destroy** it.
 *
 * Should the destroy fail, the window is shown again: a hidden window the user
 * can no longer reach is worse than one that stayed open.
 */

import { clock } from "./clock";
import { errorMessage } from "./errorMessage";
import { frontendError, frontendLog } from "./frontendLog";
import { withLoggedFallback } from "./loggedFallback";

/** How long a hidden window is left to finish an in-flight frame (ms). */
export const WINDOW_TEARDOWN_SETTLE_MS = 150;

/** The window operations the teardown needs (a subset of Tauri's `Window`). */
export interface DestroyableWindow {
  label: string;
  hide(): Promise<void>;
  show(): Promise<void>;
  destroy(): Promise<void>;
}

/** Resolve after `ms` milliseconds. */
function settle(ms: number): Promise<void> {
  return new Promise((resolve) => clock.setTimeout(resolve, ms));
}

/**
 * Hide `win`, let a frame still in flight land, then destroy it (#6368).
 *
 * A failed hide only skips the hide; a failed destroy shows the window again
 * and rethrows, so the caller still sees the failure.
 */
export async function destroyWindowSafely(
  win: DestroyableWindow,
  settleMs: number = WINDOW_TEARDOWN_SETTLE_MS
): Promise<void> {
  let hidden = false;
  try {
    await win.hide();
    hidden = true;
  } catch (err) {
    frontendLog("multi_window", `hiding ${win.label} before destroy failed: ${errorMessage(err)}`);
  }
  await settle(settleMs);
  try {
    await win.destroy();
  } catch (err) {
    frontendError("multi_window", `destroying ${win.label} failed: ${errorMessage(err)}`);
    if (hidden) {
      await withLoggedFallback(win.show(), undefined, "multi_window", `show ${win.label} again`);
    }
    throw err;
  }
}

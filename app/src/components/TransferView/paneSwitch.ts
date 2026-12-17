/** Moving between the transfer view's two panes from the keyboard (#7175). */

import type { PaneSide } from "@/services/paneTransfer";

/** The modifier fields {@link paneSwitchTarget} reads, so it works on DOM and React events. */
export interface PaneSwitchKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * Which pane a key in a pane's list asks to move to (#7175), or `null`: plain
 * ← goes to the local (left) pane, plain → to the remote (right) one. The list
 * is a single column, so the bare arrows are free; every modified arrow belongs
 * to something else (Back / Forward, Focus panel, tab reordering, workspace
 * switching), so those are left alone. A key pointing at the pane itself is `null`.
 */
export function paneSwitchTarget(e: PaneSwitchKeyEvent, from: PaneSide): PaneSide | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null;
  const to: PaneSide | null =
    e.key === "ArrowLeft" ? "local" : e.key === "ArrowRight" ? "remote" : null;
  return to === from ? null : to;
}

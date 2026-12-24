/**
 * Keep xterm's scroll area in step with its row height (#8515).
 *
 * xterm 6 scrolls by a RELATIVE pixel amount from its scroll area's position
 * (`Viewport.scrollLines`), and every public scroll call goes through it: a
 * wheel tick, `scrollLines`, `scrollPages`, `scrollToLine`, `scrollToBottom`.
 * A row height change (text size, line height, font load, pixel ratio) re-fits
 * the terminal, but the viewport only moves its scroll position when the
 * viewport row changed since its last sync, so the position stays in pixels of
 * the OLD row height. The first scroll after the change then starts from the
 * wrong row and jumps many rows. Upstream, `Viewport._sync` keeps the position
 * whenever `ydisp` equals its last recorded row; the same flaw on a plain
 * resize is https://github.com/xtermjs/xterm.js/issues/6172 (open fix:
 * https://github.com/xtermjs/xterm.js/pull/6342, re-syncing on a grid resize
 * only, so not on a row height change that keeps the grid). Drop this once
 * xterm re-syncs on every row height change.
 *
 * The fix re-aligns the scroll position to `viewport row × new row height` as
 * soon as the row height changes, the same way xterm itself re-aligns on a
 * buffer switch (it forgets the last recorded row and syncs). The viewport is
 * private, so the access stays behind this one narrow typed adapter, pinned by
 * a real-xterm test that fails loudly if an upgrade changes it.
 */
import type { IDisposable, Terminal as XTerm } from "@xterm/xterm";

import { readRawRenderedCellHeight } from "./xtermDimensions";

/** The private xterm viewport members the re-align uses. */
interface XtermViewport {
  _latestYDisp?: number;
  _sync?: () => void;
}

/** A public terminal viewed through its private `_core._viewport` handle. */
interface XtermWithViewport {
  _core?: { _viewport?: XtermViewport };
}

/**
 * Move xterm's scroll area to the current viewport row at the current row
 * height, without moving the viewport row. Returns `false` when the private
 * viewport is missing (not opened yet, or an xterm upgrade changed it).
 */
export function realignScrollArea(xterm: XTerm): boolean {
  const viewport = (xterm as unknown as XtermWithViewport)._core?._viewport;
  if (!viewport || typeof viewport._sync !== "function") return false;
  // Forget the last recorded row, so the sync moves the scroll position to the
  // live row instead of keeping it (xterm does the same on a buffer switch).
  viewport._latestYDisp = undefined;
  viewport._sync();
  return true;
}

/**
 * Re-align `xterm`'s scroll area whenever its row height changes. Checks on
 * every resize (synchronously inside a fit) and every render (any other row
 * height change, e.g. a hidden terminal shown again). Dispose to stop.
 */
export function keepScrollAreaAligned(xterm: XTerm): IDisposable {
  let rowHeight = readRawRenderedCellHeight(xterm);
  const check = () => {
    const height = readRawRenderedCellHeight(xterm);
    if (height === undefined || height === rowHeight) return;
    rowHeight = height;
    if (height > 0) realignScrollArea(xterm);
  };
  const subscriptions = [xterm.onResize(check), xterm.onRender(check)];
  return {
    dispose: () => {
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
}

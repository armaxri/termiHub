/**
 * Point at a terminal cell for the `pointTerminal` bridge verb (#8871, #8940).
 *
 * Links in terminal output (URLs, OSC 8 hyperlinks, file paths) are found by
 * xterm's linkifier only when the pointer moves over their cell, and open only
 * on a Cmd+click (macOS) or Ctrl+click (elsewhere). The bridge's `click` aims
 * at an element's centre with no modifier, so it cannot reach them. This
 * dispatches the mouse events a user's pointer produces over one cell of the
 * terminal, at that cell's centre, on the element under it: `mousemove` to
 * hover it, then `mousedown` / `mouseup` / `click` to click it. With
 * `linkModifier` every event carries the key that opens a link.
 *
 * The result is the text of the terminal's shared hover tip (#9861): the
 * hovered link's target and the key that opens it, `null` once the pointer
 * leaves the link. It is what a user sees as the link's tooltip. Since #9861
 * the app no longer sets the terminal element's native `title`, which is read
 * only as a fallback.
 */
import type { Terminal as XTerm } from "@xterm/xterm";
import { isMac } from "@/utils/platform";
import { terminalHoverTipText } from "@/services/terminalHoverTip";
import type { PointTerminalCommand, PointTerminalResult } from "./protocol";

/** The client point at the centre of viewport cell (`row`, `col`), or an error. */
function cellCentre(
  xterm: XTerm,
  screen: Element,
  row: number,
  col: number
): { x: number; y: number } | { error: string } {
  if (row < 0 || row >= xterm.rows) {
    return { error: `row ${row} is outside the viewport (0..${xterm.rows - 1})` };
  }
  if (col < 0 || col >= xterm.cols) {
    return { error: `column ${col} is outside the grid (0..${xterm.cols - 1})` };
  }
  const rect = screen.getBoundingClientRect();
  const cellWidth = rect.width / xterm.cols;
  const cellHeight = rect.height / xterm.rows;
  return { x: rect.left + (col + 0.5) * cellWidth, y: rect.top + (row + 0.5) * cellHeight };
}

/**
 * Run `command`'s gesture on `xterm`. `command.y` is a buffer line (the `y`
 * of `readTerminalCells`); it must be in the visible viewport.
 */
export function pointTerminal(
  xterm: XTerm,
  command: Pick<PointTerminalCommand, "y" | "col" | "gesture" | "linkModifier">
): PointTerminalResult | { error: string } {
  const element = xterm.element;
  const screen = element?.querySelector(".xterm-screen");
  if (!element || !screen) return { error: "the terminal is not open in the page" };
  const row = command.y - xterm.buffer.active.viewportY;
  const point = cellCentre(xterm, screen, row, command.col);
  if ("error" in point) return point;
  const doc = element.ownerDocument;
  const hit =
    typeof doc.elementFromPoint === "function" ? doc.elementFromPoint(point.x, point.y) : null;
  // xterm listens on its screen element; an event on a child (a row, the
  // canvas, the link layer) bubbles to it like a real one.
  const target = hit && screen.contains(hit) ? hit : screen;
  const withKey = command.linkModifier === true;
  const init = (button: number, buttons: number): MouseEventInit => ({
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: point.x,
    clientY: point.y,
    button,
    buttons,
    metaKey: withKey && isMac(),
    ctrlKey: withKey && !isMac(),
  });
  target.dispatchEvent(new MouseEvent("mousemove", init(0, 0)));
  if (command.gesture === "click") {
    target.dispatchEvent(new MouseEvent("mousedown", init(0, 1)));
    target.dispatchEvent(new MouseEvent("mouseup", init(0, 0)));
    target.dispatchEvent(new MouseEvent("click", init(0, 0)));
  }
  return { title: terminalHoverTipText(xterm) ?? element.getAttribute("title") };
}

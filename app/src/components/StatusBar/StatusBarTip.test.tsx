/**
 * #8756: a status-bar tooltip opens above its item in the bar, and beside the
 * "N more" popover for an item listed there, never on the neighbouring rows.
 */
import { afterEach, describe, expect, it } from "vitest";
import { ROW_TOOLTIP_GAP } from "@/components/ui/rowTooltipPlacement";
import { statusBarTipPlacement } from "./StatusBarTip";

/** Give `el` a fixed box, as a laid-out page would. */
function box(el: HTMLElement, left: number, top: number, width: number, height: number): void {
  el.getBoundingClientRect = () =>
    ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;
}

/** An item's button inside the popover's list; the popover spans `left`..`left + 276`. */
function listed(left: number): HTMLElement {
  const panel = document.createElement("div");
  panel.className = "status-bar__overflow-panel";
  const list = document.createElement("div");
  const item = document.createElement("button");
  list.appendChild(item);
  panel.appendChild(list);
  document.body.appendChild(panel);
  box(panel, left, 260, 276, 310);
  box(item, left + 10, 470, 140, 22);
  return item;
}

describe("statusBarTipPlacement", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("leaves an item in the bar to open above it", () => {
    const item = document.createElement("button");
    document.body.appendChild(item);
    expect(statusBarTipPlacement(item)).toBeNull();
  });

  it("opens beside the popover, left of it, when the popover ends at the window's edge", () => {
    window.innerWidth = 800;
    // The popover at 800x600: its right edge 10px from the window's (#8717 shot).
    const item = listed(514);
    expect(statusBarTipPlacement(item)).toEqual({
      side: "left",
      // Clear of the popover's own left edge, not just the item's.
      sideOffset: 10 + ROW_TOOLTIP_GAP,
    });
  });

  it("opens right of the popover when there is room there", () => {
    window.innerWidth = 1280;
    const item = listed(200);
    expect(statusBarTipPlacement(item)?.side).toBe("right");
    // 276 - 10 - 140: the room between the item's end and the popover's.
    expect(statusBarTipPlacement(item)?.sideOffset).toBe(126 + ROW_TOOLTIP_GAP);
  });
});

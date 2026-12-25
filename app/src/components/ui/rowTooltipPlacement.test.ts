/**
 * #6493: a list row's name tooltip opens beside the row, never on the rows
 * above and below it.
 */
import { afterEach, describe, expect, it } from "vitest";

import { FLOATING_ZOOM_VAR } from "@/utils/interfaceZoom";
import { ROW_REVEAL_CLASS } from "./rowState";
import { ROW_TOOLTIP_GAP, rowOf, rowTooltipPlacement } from "./rowTooltipPlacement";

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

/** A list of rows, each with a name label; returns the first row's name. */
function list(rowRole: string | null): { name: HTMLElement; row: HTMLElement } {
  const listEl = document.createElement("div");
  const row = document.createElement("div");
  if (rowRole) row.setAttribute("role", rowRole);
  const label = document.createElement("span");
  const name = document.createElement("span");
  label.appendChild(name);
  row.appendChild(label);
  listEl.appendChild(row);
  document.body.appendChild(listEl);
  box(listEl, 0, 0, 300, 200);
  box(row, 0, 40, 300, 24);
  box(label, 20, 44, 200, 16);
  box(name, 20, 44, 200, 16);
  return { name, row };
}

/**
 * #8234: a Saved tree row. The 22px row button sits in a 24px wrapper whose
 * star, Start and "…" (24px buttons) stand beside it; the height walk alone
 * stops at the button.
 */
function treeRow(): { name: HTMLElement; button: HTMLElement; wrapper: HTMLElement } {
  const { name, row: button } = list("treeitem");
  const wrapper = document.createElement("div");
  wrapper.className = `connection-tree__item-row ui-row ${ROW_REVEAL_CLASS}`;
  wrapper.setAttribute("role", "none");
  button.replaceWith(wrapper);
  wrapper.appendChild(button);
  const actions = document.createElement("span");
  wrapper.appendChild(actions);
  box(wrapper, 48, 233, 259, 24);
  box(button, 48, 234, 175, 22);
  box(actions, 223, 233, 76, 24);
  box(name, 80, 237, 120, 16);
  return { name, button, wrapper };
}

function setWindow(width: number, height: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
}

afterEach(() => {
  document.body.innerHTML = "";
  document.documentElement.style.removeProperty(FLOATING_ZOOM_VAR);
  setWindow(1024, 768);
});

describe("rowOf", () => {
  it("finds a row that says it is one", () => {
    const { name, row } = list("option");
    expect(rowOf(name)).toBe(row);
  });

  it("takes in a box just as high around the row: its actions beside it", () => {
    const { name, row } = list("option");
    const wrapper = document.createElement("div");
    row.replaceWith(wrapper);
    wrapper.appendChild(row);
    box(wrapper, 0, 40, 320, 24);
    expect(rowOf(name)).toBe(wrapper);
  });

  it("takes the row that holds the actions, though they stand taller than its button", () => {
    const { name, wrapper } = treeRow();
    expect(rowOf(name)).toBe(wrapper);
  });

  it("finds an unmarked row by its height: the box that is still one row", () => {
    const { name, row } = list(null);
    expect(rowOf(name)).toBe(row);
  });
});

describe("rowTooltipPlacement", () => {
  it("opens right of the row's end, clear of the row", () => {
    setWindow(800, 600);
    const { name } = list("menuitemradio");
    // The row ends 80px after the name.
    expect(rowTooltipPlacement(name)).toEqual({ side: "right", sideOffset: 80 + ROW_TOOLTIP_GAP });
  });

  it("opens a tree row's tooltip past its actions, never on them (#8234)", () => {
    for (const [width, height] of [
      [800, 600],
      [1280, 800],
    ]) {
      setWindow(width, height);
      const { name, wrapper } = treeRow();
      const placement = rowTooltipPlacement(name);
      expect(placement.side).toBe("right");
      // The tooltip's left edge: the name's right edge plus the offset.
      const tipLeft = name.getBoundingClientRect().right + placement.sideOffset;
      expect(tipLeft).toBeGreaterThanOrEqual(wrapper.getBoundingClientRect().right);
      document.body.innerHTML = "";
    }
  });

  it("opens left of the row's start when the window has no room on its right", () => {
    setWindow(800, 600);
    const { name, row } = list("option");
    box(row, 400, 40, 380, 24);
    box(name, 420, 44, 200, 16);
    expect(rowTooltipPlacement(name)).toEqual({ side: "left", sideOffset: 20 + ROW_TOOLTIP_GAP });
  });

  it("falls back to above the row, off the next one, when neither side has room", () => {
    setWindow(500, 600);
    const { name, row } = list("option");
    box(row, 100, 40, 300, 24);
    box(name, 120, 44, 200, 16);
    expect(rowTooltipPlacement(name)).toEqual({ side: "top", sideOffset: ROW_TOOLTIP_GAP });
  });

  it("counts the room beside the row at the interface size (#8728)", () => {
    // 500 viewport px right of the row hold a 260px tooltip at 100 %, but at
    // 200 % the tooltip takes 520 of them: it goes above instead.
    setWindow(800, 600);
    const { name } = list("menuitemradio");
    expect(rowTooltipPlacement(name).side).toBe("right");
    document.documentElement.style.setProperty(FLOATING_ZOOM_VAR, "2");
    expect(rowTooltipPlacement(name)).toEqual({ side: "top", sideOffset: ROW_TOOLTIP_GAP });
  });
});

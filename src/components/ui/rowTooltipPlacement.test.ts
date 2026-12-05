/**
 * #6493: a list row's name tooltip opens beside the row, never on the rows
 * above and below it.
 */
import { afterEach, describe, expect, it } from "vitest";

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

function setWindow(width: number, height: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
}

afterEach(() => {
  document.body.innerHTML = "";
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
});

/**
 * #8728: a tab strip's extents are in the px its `scrollLeft` and
 * `clientWidth` use, also while the interface zoom makes rects wider.
 */
import { afterEach, describe, expect, it } from "vitest";

import { FLOATING_ZOOM_VAR } from "@/utils/interfaceZoom";
import { exactClientWidth, tabExtents } from "./tabStripDom";

function rect(left: number, width: number): DOMRect {
  return new DOMRect(left, 0, width, 30);
}

/** A scroller at viewport x=100, scrolled 50 layout px, holding two tabs. */
function strip(scale: number): HTMLElement {
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "scrollLeft", { configurable: true, value: 50 });
  Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 400 });
  Object.defineProperty(scroller, "offsetWidth", { configurable: true, value: 400 });
  scroller.getBoundingClientRect = () => rect(100, 400 * scale);
  // Layout: tab a at 0..120, tab b at 120..240 of the content; 50 scrolled away.
  for (const [id, start] of [
    ["a", 0],
    ["b", 120],
  ] as const) {
    const tab = document.createElement("div");
    tab.setAttribute("role", "tab");
    tab.dataset.testid = `tab-${id}`;
    tab.getBoundingClientRect = () => rect(100 + (start - 50) * scale, 120 * scale);
    scroller.appendChild(tab);
  }
  return scroller;
}

afterEach(() => {
  document.documentElement.style.removeProperty(FLOATING_ZOOM_VAR);
});

describe("tabExtents", () => {
  it("measures tabs in scroll-content px at 100 %", () => {
    const extents = tabExtents(strip(1));
    expect(extents.get("a")).toEqual({ id: "a", left: 0, right: 120 });
    expect(extents.get("b")).toEqual({ id: "b", left: 120, right: 240 });
  });

  it("measures them in the same layout px at 150 %", () => {
    document.documentElement.style.setProperty(FLOATING_ZOOM_VAR, "1.5");
    const extents = tabExtents(strip(1.5));
    expect(extents.get("a")).toEqual({ id: "a", left: 0, right: 120 });
    expect(extents.get("b")).toEqual({ id: "b", left: 120, right: 240 });
  });
});

describe("exactClientWidth", () => {
  it("reads the sub-pixel width in layout px at 125 %", () => {
    document.documentElement.style.setProperty(FLOATING_ZOOM_VAR, "1.25");
    const scroller = strip(1.25);
    scroller.getBoundingClientRect = () => rect(100, 400.5 * 1.25);
    expect(exactClientWidth(scroller)).toBeCloseTo(400.5, 6);
  });
});

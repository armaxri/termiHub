/**
 * #6452: a scrolling strip (the tab group chips) is marked at each edge that
 * content runs past, so CSS fades the edge instead of clipping a chip there.
 */
import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { edgeOverflow, useEdgeOverflowMarks } from "./useEdgeOverflowMarks";

/** A strip whose scroll geometry is set by hand (jsdom does no layout). */
function strip(scrollLeft: number, clientWidth: number, scrollWidth: number): HTMLElement {
  const el = document.createElement("div");
  Object.defineProperty(el, "scrollLeft", { value: scrollLeft, configurable: true });
  Object.defineProperty(el, "clientWidth", { value: clientWidth, configurable: true });
  Object.defineProperty(el, "scrollWidth", { value: scrollWidth, configurable: true });
  return el;
}

describe("edgeOverflow", () => {
  it("marks no edge when everything fits", () => {
    expect(edgeOverflow(strip(0, 300, 300))).toEqual({ start: false, end: false });
  });

  it("marks the end while content lies past the right edge", () => {
    expect(edgeOverflow(strip(0, 300, 420))).toEqual({ start: false, end: true });
  });

  it("marks the start once scrolled, and only it at the far end", () => {
    expect(edgeOverflow(strip(60, 300, 420))).toEqual({ start: true, end: true });
    expect(edgeOverflow(strip(120, 300, 420))).toEqual({ start: true, end: false });
  });

  it("absorbs a sub-pixel difference", () => {
    expect(edgeOverflow(strip(0.5, 300, 300.5))).toEqual({ start: false, end: false });
  });
});

describe("useEdgeOverflowMarks", () => {
  function Strip({ width }: { width: number }) {
    const ref = useEdgeOverflowMarks<HTMLDivElement>();
    return (
      <div
        data-testid="strip"
        ref={(el) => {
          if (el) {
            Object.defineProperty(el, "clientWidth", { value: 300, configurable: true });
            Object.defineProperty(el, "scrollWidth", { value: width, configurable: true });
          }
          ref(el);
        }}
      />
    );
  }

  it("sets the data attributes from the strip's geometry and scrolls", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => root.render(<Strip width={420} />));
    const el = container.querySelector<HTMLElement>("[data-testid=strip]")!;
    expect(el.hasAttribute("data-overflow-end")).toBe(true);
    expect(el.hasAttribute("data-overflow-start")).toBe(false);

    Object.defineProperty(el, "scrollLeft", { value: 120, configurable: true });
    act(() => {
      el.dispatchEvent(new Event("scroll"));
    });
    expect(el.hasAttribute("data-overflow-end")).toBe(false);
    expect(el.hasAttribute("data-overflow-start")).toBe(true);
    act(() => root.unmount());
  });

  it("marks nothing when the chips fit", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => root.render(<Strip width={300} />));
    const el = container.querySelector<HTMLElement>("[data-testid=strip]")!;
    expect(el.hasAttribute("data-overflow-end")).toBe(false);
    expect(el.hasAttribute("data-overflow-start")).toBe(false);
    act(() => root.unmount());
  });
});

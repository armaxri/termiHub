/**
 * The sidebar section separator on the shared resize handle (#4329, #10050).
 *
 * The handle between two sidebar sections is `useDragResize`, the same hook
 * behind the sidebar's edge and the Transfers panel's top edge: a focusable
 * horizontal separator whose value is the upper section's share (in percent),
 * stepped with the arrows, sent to its bounds with Home and End, and evened out
 * with a double-click, like the split view's dividers.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  useSectionResize,
  SECTION_KEYBOARD_STEP_PERCENT,
  SECTION_MIN_SHARE_PERCENT,
} from "./useSectionResize";

let container: HTMLDivElement;
let root: Root;
let latestFlex: number[] = [];

function Harness({ handleIndex = 0 }: { handleIndex?: number }) {
  const { flexValues, handleProps } = useSectionResize(2, handleIndex);
  latestFlex = flexValues;
  return <div data-testid="handle" {...(handleProps ?? {})} />;
}

function render(handleIndex?: number) {
  act(() => root.render(<Harness handleIndex={handleIndex} />));
  return container.querySelector('[data-testid="handle"]') as HTMLElement;
}

function press(el: HTMLElement, key: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

function share(): number {
  return Math.round((latestFlex[0] / (latestFlex[0] + latestFlex[1])) * 100);
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("useSectionResize — the shared keyboard separator (#4329, #10050)", () => {
  it("exposes a focusable horizontal separator reporting the upper section's share", () => {
    const handle = render();
    expect(handle.getAttribute("role")).toBe("separator");
    expect(handle.getAttribute("aria-orientation")).toBe("horizontal");
    expect(handle.getAttribute("tabindex")).toBe("0");
    expect(handle.getAttribute("aria-label")).toBe("Resize sidebar sections");
    expect(handle.getAttribute("aria-valuenow")).toBe("50");
    expect(handle.getAttribute("aria-valuemin")).toBe(String(SECTION_MIN_SHARE_PERCENT));
    expect(handle.getAttribute("aria-valuemax")).toBe(String(100 - SECTION_MIN_SHARE_PERCENT));
  });

  it("ArrowDown grows the upper section and ArrowUp shrinks it, one step each", () => {
    const handle = render();
    press(handle, "ArrowDown");
    expect(share()).toBe(50 + SECTION_KEYBOARD_STEP_PERCENT);
    expect(handle.getAttribute("aria-valuenow")).toBe(String(50 + SECTION_KEYBOARD_STEP_PERCENT));
    press(handle, "ArrowUp");
    press(handle, "ArrowUp");
    expect(share()).toBe(50 - SECTION_KEYBOARD_STEP_PERCENT);
  });

  it("Home and End send the separator to its bounds", () => {
    const handle = render();
    press(handle, "End");
    expect(share()).toBe(100 - SECTION_MIN_SHARE_PERCENT);
    press(handle, "Home");
    expect(share()).toBe(SECTION_MIN_SHARE_PERCENT);
  });

  it("never collapses a section to nothing", () => {
    const handle = render();
    for (let i = 0; i < 40; i++) press(handle, "ArrowDown");
    expect(share()).toBe(100 - SECTION_MIN_SHARE_PERCENT);
    expect(latestFlex[1]).toBeGreaterThan(0);
    for (let i = 0; i < 40; i++) press(handle, "ArrowUp");
    expect(share()).toBe(SECTION_MIN_SHARE_PERCENT);
    expect(latestFlex[0]).toBeGreaterThan(0);
  });

  it("keeps the pair's total flex while stepping", () => {
    const handle = render();
    press(handle, "ArrowDown");
    press(handle, "End");
    expect(latestFlex[0] + latestFlex[1]).toBeCloseTo(2, 5);
  });

  it("a double-click evens out the two sections, like a split divider", () => {
    const handle = render();
    press(handle, "End");
    expect(share()).not.toBe(50);
    act(() => {
      handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(share()).toBe(50);
  });

  it("has no handle where there is no pair to resize", () => {
    const handle = render(-1);
    expect(handle.hasAttribute("role")).toBe(false);
    const last = render(1);
    expect(last.hasAttribute("role")).toBe(false);
  });
});

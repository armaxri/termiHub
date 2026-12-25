/**
 * A short activity bar moves the items it has no room for into "More views"
 * above the gear (#8762): the gear always stays, so do Connections and the
 * active view, and a hidden item keeps its test id on its menu row.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { ActivityBar } from "./ActivityBar";

vi.mock("@/components/OpenConnections/OpenConnectionsModal", () => ({
  OpenConnectionsModal: () => null,
}));

/** A ResizeObserver that reports the bar at `barHeight`. */
let barHeight = 0;
let observers: FakeObserver[] = [];
class FakeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {
    observers.push(this);
  }
  observe(target: Element) {
    this.target = target;
    this.fire();
  }
  target: Element | null = null;
  fire() {
    const rect = { width: 48, height: barHeight } as DOMRectReadOnly;
    this.callback(
      [{ target: this.target!, contentRect: rect } as ResizeObserverEntry],
      this as unknown as ResizeObserver
    );
  }
  disconnect() {}
  unobserve() {}
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  observers = [];
  vi.stubGlobal("ResizeObserver", FakeObserver);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(height: number) {
  barHeight = height;
  act(() => root.render(withTooltip(<ActivityBar />)));
}

function resize(height: number) {
  barHeight = height;
  act(() => observers.forEach((o) => o.fire()));
}

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const more = () => byTestId("activity-bar-more");

describe("ActivityBar — More views (#8762)", () => {
  it("shows every item and no More views when they fit", () => {
    render(1000);
    expect(more()).toBeNull();
    expect(byTestId("activity-bar-plugins")).not.toBeNull();
    expect(byTestId("activity-bar-logs")).not.toBeNull();
  });

  it("moves the lowest-ranked items into More views when the bar is short", () => {
    // The 800x600 window with the Transfers panel open: about 330 px.
    render(330);
    expect(more()).not.toBeNull();
    expect(byTestId("activity-bar-settings")).not.toBeNull();
    expect(byTestId("activity-bar-connections")).not.toBeNull();
    expect(byTestId("activity-bar-logs")).toBeNull();
    expect(byTestId("activity-bar-plugins")).toBeNull();
    const hidden = Number(more()!.getAttribute("data-hidden-count"));
    expect(hidden).toBeGreaterThan(0);
    expect(more()!.getAttribute("aria-label")).toMatch(/more views?: .*Plugins.*Log viewer/);
    // Every item, More views and the gear fit 330 px.
    const items = container.querySelectorAll(".activity-bar__item");
    expect(items.length * 48).toBeLessThanOrEqual(330);
  });

  it("keeps the active view in the bar", () => {
    act(() => useAppStore.getState().setSidebarView("plugins"));
    render(330);
    expect(byTestId("activity-bar-plugins")).not.toBeNull();
  });

  it("brings the items back when the bar grows again", () => {
    render(330);
    expect(more()).not.toBeNull();
    resize(1000);
    expect(more()).toBeNull();
    expect(byTestId("activity-bar-plugins")).not.toBeNull();
  });

  it("makes More views a roving stop between the views and the gear", () => {
    render(330);
    const items = Array.from(container.querySelectorAll<HTMLElement>(".activity-bar__item"));
    expect(items[items.length - 2]).toBe(more());
    expect(items[items.length - 1]).toBe(byTestId("activity-bar-settings"));
  });
});

/**
 * The activity bar is one Tab stop (#8594): the active view's item holds it,
 * the arrow keys for the bar's orientation move between the items (wrapping),
 * Home/End jump, and F6 still lands on the active item.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { focusLandmarkRegion } from "@/services/landmarkFocus";
import { ActivityBar } from "./ActivityBar";

vi.mock("@/components/OpenConnections/OpenConnectionsModal", () => ({
  OpenConnectionsModal: () => null,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(horizontal = false) {
  act(() => root.render(withTooltip(<ActivityBar horizontal={horizontal} />)));
}

const bar = () => container.querySelector<HTMLElement>("nav.activity-bar")!;
const items = () => Array.from(bar().querySelectorAll<HTMLElement>(".activity-bar__item"));
const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const tabStops = () => items().filter((el) => el.tabIndex === 0);

function press(key: string, init: KeyboardEventInit = {}) {
  const target = document.activeElement as HTMLElement;
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
  });
}

describe("ActivityBar — one Tab stop with roving focus (#8594)", () => {
  it("makes the active view's item the only Tab stop", () => {
    act(() => useAppStore.getState().setSidebarView("services"));
    render();
    expect(items().length).toBeGreaterThan(3);
    expect(tabStops()).toEqual([byTestId("activity-bar-services")]);
  });

  it("makes the first item the stop while the sidebar is collapsed", () => {
    act(() => useAppStore.setState({ sidebarCollapsed: true }));
    render();
    expect(tabStops()).toEqual([items()[0]]);
  });

  it("moves with Up/Down in a side bar, wrapping, and jumps with Home/End", () => {
    render();
    const all = items();
    act(() => all[0].focus());
    press("ArrowDown");
    expect(document.activeElement).toBe(all[1]);
    // The stop follows the focus while it is in the bar.
    expect(tabStops()).toEqual([all[1]]);
    press("ArrowUp");
    press("ArrowUp");
    expect(document.activeElement).toBe(all[all.length - 1]);
    expect(document.activeElement).toBe(byTestId("activity-bar-settings"));
    press("Home");
    expect(document.activeElement).toBe(all[0]);
    press("End");
    expect(document.activeElement).toBe(byTestId("activity-bar-settings"));
    // Left/Right do not move in a vertical bar.
    act(() => all[0].focus());
    press("ArrowRight");
    expect(document.activeElement).toBe(all[0]);
  });

  it("moves with Left/Right in a bar at the top, not Up/Down", () => {
    render(true);
    const all = items();
    act(() => all[0].focus());
    press("ArrowRight");
    expect(document.activeElement).toBe(all[1]);
    press("ArrowLeft");
    expect(document.activeElement).toBe(all[0]);
    press("ArrowDown");
    expect(document.activeElement).toBe(all[0]);
  });

  it("leaves arrow keys with a modifier alone", () => {
    render();
    const all = items();
    act(() => all[0].focus());
    press("ArrowDown", { ctrlKey: true });
    expect(document.activeElement).toBe(all[0]);
  });

  it("gives the stop back to the active view once the focus leaves the bar", () => {
    render();
    const all = items();
    act(() => all[0].focus());
    press("ArrowDown");
    press("ArrowDown");
    expect(tabStops()).toEqual([all[2]]);
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    act(() => outside.focus());
    expect(tabStops()).toEqual([byTestId("activity-bar-connections")]);
    outside.remove();
  });

  it("still opens a view on click, and F6 lands on the active item", () => {
    render();
    act(() => byTestId("activity-bar-workspaces").click());
    expect(useAppStore.getState().sidebarView).toBe("workspaces");
    expect(tabStops()).toEqual([byTestId("activity-bar-workspaces")]);
    act(() => (document.activeElement as HTMLElement).blur());
    act(() => {
      expect(focusLandmarkRegion("activity-bar", bar())).toBe(true);
    });
    expect(document.activeElement).toBe(byTestId("activity-bar-workspaces"));
  });
});

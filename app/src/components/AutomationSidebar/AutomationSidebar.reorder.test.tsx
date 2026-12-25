/**
 * Reordering automations (#7906): the maintainer could drag connections into a
 * new order but not automations. They move the way connections do, through
 * the shared reorder implementation: drag, Ctrl/Cmd+Shift+ArrowUp/Down, and
 * the row menu's Move up / Move down, and the order is stored.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { withTooltip } from "@/test/tooltip";
import { installResizeObserverMock, type ResizeObserverMock } from "@/test/resizeObserver";
import { openAutomationRowMenu } from "@/test/automationRowMenu";
import type { Automation } from "@/types/generated/Automation";

const invoke = vi.fn((..._args: unknown[]) => Promise.resolve([] as unknown));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

import { useAppStore } from "@/store/appStore";
import { automationLibraryState } from "@/store/slices/automationStoreState";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { AutomationSidebar } from "./AutomationSidebar";
import { useAutomationSections } from "./automationSections";
import { expectPointerDraggable } from "@/test/dragDescription";

setupConnectionsRegion();

const automation = (id: string, name: string): Automation => ({
  id,
  name,
  tags: [],
  triggers: [],
  createdAt: "",
  updatedAt: "",
  steps: [{ kind: "send-command", command: "true" }],
});
const library = [automation("a", "Alpha"), automation("b", "Bravo"), automation("c", "Charlie")];

let container: HTMLDivElement;
let root: Root;
let ro: ResizeObserverMock;

const row = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="automation-item-${id}"]`)!;
const rowIds = () =>
  Array.from(document.querySelectorAll('[role="treeitem"]')).map((el) =>
    el.getAttribute("data-testid")!.replace("automation-item-", "")
  );
const reorderCalls = () =>
  invoke.mock.calls.filter(([cmd]) => cmd === "reorder_automations").map(([, args]) => args);

async function render(): Promise<void> {
  useAppStore.setState(automationLibraryState(library));
  await act(async () => root.render(withTooltip(<AutomationSidebar />)));
  await flushAsync();
}

function moveKey(el: HTMLElement, key: "ArrowUp" | "ArrowDown"): void {
  act(() => {
    el.focus();
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key, ctrlKey: true, shiftKey: true, bubbles: true })
    );
  });
}

beforeEach(() => {
  ro = installResizeObserverMock();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  invoke.mockClear();
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({ loadAutomationRuns: vi.fn(() => Promise.resolve()) });
  useAutomationSections.setState(useAutomationSections.getInitialState());
  seedConnectionsRegion({ connections: [] });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  ro.restore();
});

describe("reordering automations (#7906)", () => {
  it("makes every row draggable, like a connection row", async () => {
    await render();
    for (const id of ["a", "b", "c"]) {
      expectPointerDraggable(row(id));
    }
  });

  it("moves a row down with Ctrl+Shift+ArrowDown, keeps it focused and stores the order", async () => {
    await render();
    moveKey(row("a"), "ArrowDown");
    await flushAsync();
    expect(rowIds()).toEqual(["b", "a", "c"]);
    expect(reorderCalls()).toEqual([{ automationIds: ["b", "a", "c"] }]);
    expect(document.activeElement).toBe(row("a"));
  });

  it("does not move the first row up", async () => {
    await render();
    moveKey(row("a"), "ArrowUp");
    await flushAsync();
    expect(rowIds()).toEqual(["a", "b", "c"]);
    expect(reorderCalls()).toEqual([]);
  });

  it("offers Move up / Move down in the row menu, off where the row cannot go", async () => {
    await render();
    openAutomationRowMenu("a");
    const up = document.querySelector<HTMLElement>('[data-testid="automation-menu-move-up-a"]')!;
    const down = document.querySelector<HTMLElement>(
      '[data-testid="automation-menu-move-down-a"]'
    )!;
    expect(up.hasAttribute("data-disabled")).toBe(true);
    expect(down.hasAttribute("data-disabled")).toBe(false);
    act(() => down.click());
    await flushAsync();
    expect(rowIds()).toEqual(["b", "a", "c"]);
    expect(reorderCalls()).toEqual([{ automationIds: ["b", "a", "c"] }]);
  });

  it("keeps the user's order while searching, and moves among the rows it shows", async () => {
    await render();
    const input = document.querySelector<HTMLInputElement>('[data-testid="automation-search"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      // "Alpha" and "Charlie" match, "Bravo" does not.
      setter.call(input, "ha");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(rowIds()).toEqual(["a", "c"]);
    moveKey(row("c"), "ArrowUp");
    await flushAsync();
    // "c" took "a"'s place in the full order; the hidden "b" kept its own.
    expect(reorderCalls()).toEqual([{ automationIds: ["c", "a", "b"] }]);
    expect(rowIds()).toEqual(["c", "a"]);
  });
});

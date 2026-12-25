/**
 * One reorder behaviour in every saved-item list with a user order (#7906):
 * Workspaces and Schedules move a row the way Connections and Automations do,
 * with Ctrl/Cmd+Shift+ArrowUp/Down and the row menu's Move up / Move down, and
 * store the new order through their reorder command. (Automations have their
 * own test: AutomationSidebar.reorder.test.tsx.)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { withTooltip } from "@/test/tooltip";
import { installResizeObserverMock, type ResizeObserverMock } from "@/test/resizeObserver";
import { openMenu } from "@/test/automationRowMenu";
import type { ScheduleView } from "@/types/schedule";
import type { WorkspaceSummary } from "@/types/workspace";

const invoke = vi.fn((..._args: unknown[]) => Promise.resolve(undefined as unknown));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { WorkspaceSidebar } from "@/components/WorkspaceSidebar/WorkspaceSidebar";
import { SchedulesSection } from "@/components/Schedules/SchedulesSection";
import { expectPointerDraggable } from "@/test/dragDescription";

setupConnectionsRegion();

const workspace = (id: string): WorkspaceSummary => ({ id, name: id, connectionCount: 1 });
const schedule = (id: string): ScheduleView => ({
  id,
  name: id,
  action: { kind: "automation", automationId: "wf-1" },
  targets: { kind: "connections", connectionIds: [] },
  rule: { kind: "interval", everyMinutes: 15 },
  missedRuns: "skip",
  enabled: false,
  running: false,
  createdAt: "",
  updatedAt: "",
});

interface ListCase {
  name: string;
  seed: () => void;
  render: () => ReactElement;
  row: (id: string) => string;
  moveItem: (direction: "up" | "down", id: string) => string;
  more: (id: string) => string;
  command: string;
  argsOf: (ids: string[]) => Record<string, string[]>;
}

const cases: ListCase[] = [
  {
    name: "Workspaces",
    seed: () => useAppStore.setState({ workspaces: ["w1", "w2", "w3"].map(workspace) }),
    render: () => <WorkspaceSidebar />,
    row: (id) => `workspace-item-${id}`,
    moveItem: (d, id) => `workspace-move-${d}-${id}`,
    more: (id) => `workspace-more-${id}`,
    command: "reorder_workspaces",
    argsOf: (ids) => ({ workspaceIds: ids }),
  },
  {
    name: "Schedules",
    seed: () => useAppStore.setState({ schedules: ["w1", "w2", "w3"].map(schedule) }),
    render: () => <SchedulesSection />,
    row: (id) => `schedule-item-${id}`,
    moveItem: (d, id) => `schedule-menu-move-${d}-${id}`,
    more: (id) => `schedule-more-${id}`,
    command: "reorder_schedules",
    argsOf: (ids) => ({ scheduleIds: ids }),
  },
];

let container: HTMLDivElement;
let root: Root;
let ro: ResizeObserverMock;

const el = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
const rowOrder = () =>
  Array.from(document.querySelectorAll('[role="treeitem"]')).map((r) =>
    r.getAttribute("data-testid")!.replace(/^(workspace|schedule)-item-/, "")
  );
const calls = (command: string) =>
  invoke.mock.calls.filter(([cmd]) => cmd === command).map(([, args]) => args);

beforeEach(() => {
  ro = installResizeObserverMock();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  invoke.mockClear();
  useAppStore.setState(useAppStore.getInitialState());
  seedConnectionsRegion({ connections: [] });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  ro.restore();
});

describe.each(cases)("reordering $name (#7906)", (c) => {
  async function render(): Promise<void> {
    c.seed();
    await act(async () => root.render(withTooltip(c.render())));
    await flushAsync();
  }

  it("makes every row draggable, like a connection row", async () => {
    await render();
    expectPointerDraggable(el(c.row("w1")));
  });

  it("moves a row with Ctrl+Shift+ArrowUp, keeps it focused and stores the order", async () => {
    await render();
    const row = el(c.row("w3"));
    act(() => {
      row.focus();
      row.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowUp",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
        })
      );
    });
    await flushAsync();
    expect(rowOrder()).toEqual(["w1", "w3", "w2"]);
    expect(calls(c.command)).toEqual([c.argsOf(["w1", "w3", "w2"])]);
    expect(document.activeElement).toBe(el(c.row("w3")));
  });

  it("offers Move up / Move down in the row menu", async () => {
    await render();
    openMenu(c.more("w1"));
    expect(el(c.moveItem("up", "w1")).hasAttribute("data-disabled")).toBe(true);
    act(() => el(c.moveItem("down", "w1")).click());
    await flushAsync();
    expect(rowOrder()).toEqual(["w2", "w1", "w3"]);
    expect(calls(c.command)).toEqual([c.argsOf(["w2", "w1", "w3"])]);
  });
});

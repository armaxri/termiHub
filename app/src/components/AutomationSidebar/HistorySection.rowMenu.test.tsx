/**
 * The automation history's one row menu and keys (#7967): right-click, "…"
 * and Shift+F10 open the same menu, "Remove from history" last on a run; the
 * arrow keys, Home and End move between rows; Enter shows or hides a row's
 * details; Delete removes the focused run, with Undo.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { HistorySection } from "./HistorySection";
import { withTooltip } from "@/test/tooltip";
import { expectOneRowMenu, keyDown, pressOnRow } from "@/test/rowMenuContract";
import { useAppStore } from "@/store/appStore";
import { resetHiddenSets } from "@/utils/hiddenItems";
import { UNDO_WINDOW_MS } from "@/utils/undoableDelete";
import type { ScheduleView } from "@/types/schedule";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { freezeDate } from "@/test/frozenDate";

freezeDate();

function run(id: string, automationId: string, automationName: string): AutomationRun {
  return {
    id,
    automationId,
    automationName,
    startedAt: "2026-09-20T00:00:00Z",
    endedAt: "2026-09-20T00:00:03Z",
    status: "completed",
    stepsCompleted: 1,
    total: 1,
    origin: "manual",
  };
}

const RUNS = [run("r1", "a1", "Deploy"), run("r2", "a2", "Rotate logs")];

const MISSED: ScheduleView = {
  id: "s1",
  name: "Every night",
  action: { kind: "automation", automationId: "a2" },
  history: [
    {
      at: "2026-09-19T08:00:00Z",
      outcome: "skipped",
      missedDueAt: "2026-09-19T00:00:00Z",
      message: "termiHub was closed",
    },
  ],
} as unknown as ScheduleView;

let container: HTMLDivElement;
let root: Root;
const clearAutomationRuns = vi.fn<(ids?: string[]) => Promise<void>>(() => Promise.resolve());

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function render() {
  useAppStore.setState({
    automationRuns: RUNS,
    automations: [{ id: "a1", name: "Deploy", steps: [], triggers: [] } as never],
    schedules: [MISSED],
    loadAutomationRuns: () => Promise.resolve(),
    clearAutomationRuns,
  });
  act(() => {
    root.render(withTooltip(<HistorySection automationId={null} onFilterChange={vi.fn()} />));
  });
}

describe("Automation history: one row menu and keys (#7967)", () => {
  beforeEach(() => {
    resetHiddenSets();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    render();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("lists the entries as a tree of rows with one roving tab stop", () => {
    const tree = q("automation-history-list")!;
    expect(tree.getAttribute("role")).toBe("tree");
    const rows = [...tree.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    expect(rows.map((r) => r.dataset.testid)).toEqual([
      "automation-run-toggle-r1",
      "automation-run-toggle-r2",
      expect.stringMatching(/^automation-gap-toggle-s1/),
    ]);
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    expect(rows[0].getAttribute("aria-expanded")).toBe("false");
  });

  it("opens one menu on a run by right-click, … and Shift+F10, Remove last", () => {
    expect(expectOneRowMenu(q("automation-run-toggle-r1")!)).toEqual([
      "Show detailsEnter",
      "Edit…",
      "Run again…",
      "---",
      "Remove from historyDelete",
    ]);
    // Its automation is gone: only the details and the removal are left.
    expect(expectOneRowMenu(q("automation-run-toggle-r2")!)).toEqual([
      "Show detailsEnter",
      "---",
      "Remove from historyDelete",
    ]);
  });

  it("opens one menu on a missed time, with nothing to remove", () => {
    const gap = document.querySelector<HTMLElement>('[data-testid^="automation-gap-toggle-s1"]')!;
    expect(expectOneRowMenu(gap)).toEqual(["Show detailsEnter", "Edit schedule", "Run now…"]);
  });

  it("moves with the arrow keys, Home and End; Enter shows and hides details", () => {
    const first = q("automation-run-toggle-r1")!;
    pressOnRow(first, "ArrowDown");
    expect(document.activeElement).toBe(q("automation-run-toggle-r2"));
    keyDown(document.activeElement!, "End");
    expect(document.activeElement?.getAttribute("data-testid")).toMatch(/^automation-gap-toggle/);
    keyDown(document.activeElement!, "Home");
    expect(document.activeElement).toBe(first);
    keyDown(first, "Enter");
    expect(first.getAttribute("aria-expanded")).toBe("true");
    expect(q("automation-run-details-r1")).not.toBeNull();
    keyDown(first, "Enter");
    expect(first.getAttribute("aria-expanded")).toBe("false");
  });

  it("removes the focused run with Delete, at once and with Undo", async () => {
    vi.useFakeTimers();
    pressOnRow(q("automation-run-toggle-r2")!, "Delete");
    expect(q("automation-run-toggle-r2")).toBeNull();
    expect(q("automation-run-toggle-r1")).not.toBeNull();
    // Committed once the Undo window ends.
    expect(clearAutomationRuns).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS + 100);
    });
    expect(clearAutomationRuns).toHaveBeenCalledWith(["r2"]);
  });
});

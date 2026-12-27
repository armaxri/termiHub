/**
 * A network tool history's one row menu and keys (#9687), as in Recent and
 * the automation history: right-click, "…" and Shift+F10 open the same menu,
 * "Remove from history" last; Enter views the focused run; Delete removes it.
 * A removal asks nothing, offers Undo, and Undo brings the run back.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { NetworkToolRun } from "@/types/network";
import { withTooltip } from "@/test/tooltip";
import { chooseMenuItem, expectOneRowMenu, keyDown, pressOnRow } from "@/test/rowMenuContract";
import { flushPendingDeletes } from "@/utils/undoableDelete";

const api = vi.hoisted(() => ({
  listNetworkToolRuns: vi.fn(),
  recordNetworkToolRun: vi.fn(),
  deleteNetworkToolRun: vi.fn(() => Promise.resolve()),
  clearNetworkToolHistory: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/services/networkHistoryApi", () => api);
vi.mock("@/store/useProjectedSettings", () => ({ useProjectedSettings: () => ({}) }));
vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({ remoteAgents: [] }),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const { toastInfo } = vi.hoisted(() => ({ toastInfo: vi.fn() }));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, toast: { ...actual.toast, info: toastInfo } };
});

import { useNetworkToolHistoryStore } from "@/store/networkToolHistoryStore";
import { NetworkToolHistory } from "./NetworkToolHistory";

function pingRun(id: string, host: string): NetworkToolRun {
  return {
    id,
    tool: "ping",
    params: { host, intervalMs: 1000, count: 4 },
    runLocation: { kind: "thisComputer" },
    startedAt: "2026-09-26T10:00:00Z",
    endedAt: "2026-09-26T10:00:04Z",
    status: "completed",
    summary: `${host}: 4/4 received`,
  };
}

const RUNS = [pingRun("p1", "alpha.example"), pingRun("p2", "beta.example")];

let container: HTMLDivElement;
let root: Root;
const onRerun = vi.fn();

const rows = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-testid="network-history-row"]'));
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

beforeEach(async () => {
  vi.clearAllMocks();
  api.listNetworkToolRuns.mockResolvedValue(RUNS);
  useNetworkToolHistoryStore.setState({ runs: [], loaded: false });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(withTooltip(<NetworkToolHistory tool="ping" onRerun={onRerun} />));
  });
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () => q("network-history-toggle")!.click());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("NetworkToolHistory row menu and keys (#9687)", () => {
  it("opens one menu on a run by right-click, … and Shift+F10, Remove from history last", () => {
    expect(expectOneRowMenu(rows()[0])).toEqual([
      "View runEnter",
      "Re-run",
      "---",
      "Remove from historyDelete",
    ]);
  });

  it("says Remove from history on the row's × button, never Delete run", () => {
    const button = rows()[0].querySelector<HTMLElement>('[data-testid="network-history-remove"]')!;
    expect(button.getAttribute("aria-label")).toBe("Remove from history");
    expect(document.body.textContent).not.toContain("Delete run");
    expect(document.querySelector('[aria-label="Delete run"]')).toBeNull();
  });

  it("moves with the arrow keys; Enter views the focused run", async () => {
    pressOnRow(rows()[0], "ArrowDown");
    expect(document.activeElement).toBe(rows()[1]);
    await act(async () => keyDown(document.activeElement!, "Enter"));
    expect(q("network-run-detail")!.textContent).toContain("beta.example");
  });

  it("removes the focused run with Delete, at once, without asking, with Undo", async () => {
    pressOnRow(rows()[1], "Delete");
    expect(q("confirm-delete-dialog")).toBeNull();
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain("alpha.example");
    expect(toastInfo).toHaveBeenCalledWith(
      expect.stringMatching(/^Removed “beta\.example, .+” from history$/),
      expect.objectContaining({ testId: "network-history-remove-undo-toast" })
    );
    expect(api.deleteNetworkToolRun).not.toHaveBeenCalled();
    await act(() => flushPendingDeletes());
    expect(api.deleteNetworkToolRun).toHaveBeenCalledWith("p2");
  });

  it("removes from the menu's Remove from history, and Undo brings the run back", async () => {
    pressOnRow(rows()[0], "F10", { shiftKey: true });
    chooseMenuItem("network-history-menu-remove-p1");
    expect(rows()).toHaveLength(1);
    const [, opts] = toastInfo.mock.calls[toastInfo.mock.calls.length - 1] as [
      string,
      { action: { onClick(): void } },
    ];
    act(() => opts.action.onClick());
    expect(rows()).toHaveLength(2);
    await act(() => flushPendingDeletes());
    expect(api.deleteNetworkToolRun).not.toHaveBeenCalled();
  });
});

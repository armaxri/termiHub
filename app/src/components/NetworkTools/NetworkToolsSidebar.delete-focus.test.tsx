/**
 * #6850: deleting a monitor from its row's menu keeps focus in the list, as
 * the connection tree does: on the next row, else the previous one, else the
 * Monitors heading.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { flushPendingDeletes } from "@/utils/undoableDelete";
import { NetworkToolsSidebar } from "./NetworkToolsSidebar";
import { useDeletedMonitors } from "./monitorDelete";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorPause: vi.fn(() => Promise.resolve()),
  networkHttpMonitorResume: vi.fn(() => Promise.resolve()),
  networkHttpMonitorRemove: vi.fn(() => Promise.resolve()),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/services/networkHistoryApi", () => ({
  listHttpMonitorChecks: vi.fn(() => Promise.resolve([])),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), fireAndForget: vi.fn() }));

const monitor = (id: string): HttpMonitorState =>
  ({
    config: { id, url: `https://${id}.example/health`, intervalMs: 30_000 },
    running: false,
    paused: false,
    lastResult: null,
  }) as unknown as HttpMonitorState;

let container: HTMLDivElement;
let root: Root;
const flush = () => act(async () => void (await Promise.resolve()));

async function render(ids: string[]) {
  vi.mocked(networkHttpMonitorList).mockResolvedValue(ids.map(monitor));
  await act(async () => {
    root.render(withTooltip(<NetworkToolsSidebar />));
  });
  await flush();
}

/** Delete `id` from its row's menu, the way a keyboard user does. */
async function deleteFromMenu(id: string) {
  const open = container.querySelector<HTMLElement>(`[data-testid="monitor-open-${id}"]`)!;
  act(() => open.focus());
  const row = container.querySelector(`[data-testid="monitor-row-${id}"]`)!;
  act(() => {
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  await flush();
  const item = document.querySelector<HTMLElement>(`[data-testid="monitor-menu-delete-${id}"]`)!;
  act(() => item.click());
  await flush();
  // The one delete flow asks first (#7909).
  const confirm = document.querySelector<HTMLElement>('[data-testid="confirm-delete-confirm"]')!;
  act(() => confirm.click());
  await flush();
}

/** Wait for focus to settle on the element with `testId`. */
async function focusedOn(testId: string): Promise<string | null> {
  for (let i = 0; i < 40; i++) {
    if (document.activeElement?.getAttribute("data-testid") === testId) break;
    await act(() => vi.advanceTimersByTimeAsync(25));
  }
  return document.activeElement?.getAttribute("data-testid") ?? null;
}

describe("NetworkToolsSidebar — focus after deleting a monitor (#6850)", () => {
  beforeEach(() => {
    // The focus rescue polls on timers; fake them so the test never sleeps.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    useDeletedMonitors.setState({ ids: [] });
    useAppStore.setState({ httpMonitors: [], openNetworkDiagnosticTab: vi.fn() });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(() => flushPendingDeletes());
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("moves to the next row", async () => {
    await render(["a", "b", "c"]);
    await deleteFromMenu("b");
    expect(await focusedOn("monitor-open-c")).toBe("monitor-open-c");
  });

  it("moves to the previous row when the last one goes", async () => {
    await render(["a", "b"]);
    await deleteFromMenu("b");
    expect(await focusedOn("monitor-open-a")).toBe("monitor-open-a");
  });

  it("moves to the Monitors heading when none is left", async () => {
    await render(["a"]);
    await deleteFromMenu("a");
    expect(await focusedOn("network-monitors-heading")).toBe("network-monitors-heading");
  });
});

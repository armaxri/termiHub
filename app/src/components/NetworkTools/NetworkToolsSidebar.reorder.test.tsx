/**
 * #7977: the monitors have the user's order, moved the one way every list
 * with a user order moves (#7906): drag, Ctrl/Cmd+Shift+ArrowUp/Down and the
 * row menu's Move up / Move down, stored through `network_http_monitor_reorder`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList, networkHttpMonitorReorder } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { openMenu } from "@/test/automationRowMenu";
import { NetworkToolsSidebar } from "./NetworkToolsSidebar";
import { useDeletedMonitors } from "./monitorDelete";
import { expectPointerDraggable } from "@/test/dragDescription";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  networkHttpMonitorReorder: vi.fn(() => Promise.resolve()),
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
    config: { id, name: id, url: `https://${id}.example/health`, intervalMs: 30_000 },
    running: false,
    paused: false,
    lastResult: null,
  }) as unknown as HttpMonitorState;

let container: HTMLDivElement;
let root: Root;
const flush = () => act(async () => void (await Promise.resolve()));
const el = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
const rowOrder = () =>
  Array.from(container.querySelectorAll('[data-testid^="monitor-row-"]')).map((r) =>
    r.getAttribute("data-testid")!.replace(/^monitor-row-/, "")
  );

async function render(ids: string[]) {
  vi.mocked(networkHttpMonitorList).mockResolvedValue(ids.map(monitor));
  await act(async () => {
    root.render(withTooltip(<NetworkToolsSidebar />));
  });
  await flush();
}

describe("NetworkToolsSidebar — the user's order of the monitors (#7977)", () => {
  beforeEach(() => {
    useDeletedMonitors.setState({ ids: [] });
    useAppStore.setState({ httpMonitors: [], openNetworkDiagnosticTab: vi.fn() });
    vi.mocked(networkHttpMonitorReorder).mockClear();
    vi.mocked(networkHttpMonitorReorder).mockResolvedValue(undefined);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("makes every monitor row draggable, like a connection row", async () => {
    await render(["a", "b"]);
    expectPointerDraggable(el("monitor-row-a"));
  });

  it("moves a row with Ctrl+Shift+ArrowUp, keeps it focused and stores the order", async () => {
    await render(["a", "b", "c"]);
    const row = el("monitor-row-c");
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
    await flush();
    expect(rowOrder()).toEqual(["a", "c", "b"]);
    expect(networkHttpMonitorReorder).toHaveBeenCalledWith(["a", "c", "b"]);
    expect(document.activeElement).toBe(el("monitor-row-c"));
  });

  it("offers Move up / Move down in the row menu", async () => {
    await render(["a", "b", "c"]);
    openMenu("monitor-more-a");
    expect(el("monitor-menu-move-up-a").hasAttribute("data-disabled")).toBe(true);
    act(() => el("monitor-menu-move-down-a").click());
    await flush();
    expect(rowOrder()).toEqual(["b", "a", "c"]);
    expect(networkHttpMonitorReorder).toHaveBeenCalledWith(["b", "a", "c"]);
  });

  it("puts the old order back when storing it fails", async () => {
    vi.mocked(networkHttpMonitorReorder).mockRejectedValue(new Error("disk full"));
    await render(["a", "b"]);
    openMenu("monitor-more-a");
    act(() => el("monitor-menu-move-down-a").click());
    await flush();
    await flush();
    expect(rowOrder()).toEqual(["a", "b"]);
  });
});

/**
 * #6343: a sidebar monitor row's context menu offers Edit, which opens the
 * HTTP monitor page with that monitor loaded into its form.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { NetworkToolsSidebar } from "./NetworkToolsSidebar";
import { useMonitorEditRequest } from "./monitorEditRequest";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorPause: vi.fn(() => Promise.resolve()),
  networkHttpMonitorResume: vi.fn(() => Promise.resolve()),
  networkHttpMonitorRemove: vi.fn(() => Promise.resolve()),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const MONITOR: HttpMonitorState = {
  config: {
    id: "mon-1",
    url: "https://shop.example/health",
    intervalMs: 30_000,
    method: "GET",
    expectedStatus: 200,
    timeoutMs: 10_000,
    name: "Shop",
  },
  running: false,
  paused: false,
  lastResult: null,
} as unknown as HttpMonitorState;

let container: HTMLDivElement;
let root: Root;
const openTab = vi.fn();
const flush = () => act(async () => void (await Promise.resolve()));

describe("NetworkToolsSidebar — Edit from a monitor row (#6343)", () => {
  beforeEach(() => {
    openTab.mockReset();
    useMonitorEditRequest.getState().clear();
    useAppStore.setState({ httpMonitors: [], openNetworkDiagnosticTab: openTab });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("asks the monitor page to edit the row's monitor", async () => {
    vi.mocked(networkHttpMonitorList).mockResolvedValue([MONITOR]);
    await act(async () => {
      root.render(withTooltip(<NetworkToolsSidebar />));
    });
    await flush();
    const row = container.querySelector('[data-testid="monitor-row-mon-1"]')!;
    act(() => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await flush();
    const items = [...document.querySelectorAll("[role=menuitem]")].map((i) =>
      (i.textContent ?? "").trim()
    );
    expect(items).toContain("Edit…");
    const edit = document.querySelector<HTMLElement>('[data-testid="monitor-menu-edit-mon-1"]')!;
    act(() => edit.click());
    await flush();
    expect(useMonitorEditRequest.getState().editId).toBe("mon-1");
    expect(openTab).toHaveBeenCalledWith("http-monitor");
  });
});

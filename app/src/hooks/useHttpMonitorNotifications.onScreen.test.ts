import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/networkApi", () => ({
  onHttpMonitorCheck: vi.fn(),
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));

// The real toast hub over a mocked sonner: what reaches sonner is on screen,
// what reaches the history is in Recent notifications (#9498).
const sonner = vi.hoisted(() => ({
  success: vi.fn((_m: unknown, _o?: unknown) => "s"),
  error: vi.fn((_m: unknown, _o?: unknown) => "e"),
  dismiss: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: sonner }));

import { onHttpMonitorCheck } from "@/services/networkApi";
import { toast } from "@/components/ui";
import type { HttpCheckResult, HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { useSidebarSections } from "@/components/Sidebar/sidebarSections";
import { NETWORK_SECTIONS } from "@/components/NetworkTools/networkSidebarSections";
import { useMonitorDownAlerts } from "@/components/NetworkTools/monitorDownAlerts";
import { getToastHistory, resetToastHistory } from "@/components/ui/Toast/toastHistory";
import { useHttpMonitorNotifications } from "./useHttpMonitorNotifications";

const mockOnCheck = vi.mocked(onHttpMonitorCheck);
const mockToast = sonner;

function HookConsumer() {
  useHttpMonitorNotifications();
  return null;
}

function monitor(id: string, name: string): HttpMonitorState {
  return {
    config: { id, url: `https://${id}.example/health`, intervalMs: 30_000, name },
    running: true,
    paused: false,
    lastResult: null,
  } as unknown as HttpMonitorState;
}

function result(ok: boolean): HttpCheckResult {
  return {
    monitorId: "mon-1",
    statusCode: ok ? 200 : 503,
    latencyMs: 12,
    ok,
    timestampMs: Date.now(),
  };
}

/** Show (or hide) the Network tools sidebar with its Monitors section open. */
function showNetworkSidebar(on: boolean) {
  const state = useAppStore.getState();
  useAppStore.setState({
    sidebarView: on ? "network-tools" : "connections",
    sidebarCollapsed: false,
    sidebarNarrow: false,
    layoutConfig: { ...state.layoutConfig, sidebarVisible: true },
  });
}

describe("useHttpMonitorNotifications while the monitor is on screen (#9228)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let checkHandler: ((r: HttpCheckResult) => void) | undefined;

  beforeEach(() => {
    toast.dismiss();
    vi.clearAllMocks();
    resetToastHistory();
    useAppStore.setState({ httpMonitors: [monitor("mon-1", "Shop front page")] });
    useSidebarSections.setState({ choices: {} });
    useMonitorDownAlerts.setState({ downIds: [] });
    mockOnCheck.mockImplementation((cb) => {
      checkHandler = cb;
      return Promise.resolve(() => {});
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    showNetworkSidebar(false);
  });

  async function emit(r: HttpCheckResult) {
    act(() => checkHandler?.(r));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  async function mount() {
    await act(async () => {
      root.render(createElement(HookConsumer));
    });
  }

  it("raises no down or recovered toast while its row shows, but records both", async () => {
    showNetworkSidebar(true);
    await mount();
    await emit(result(true));
    await emit(result(false));
    await emit(result(true));
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(mockToast.success).not.toHaveBeenCalled();
    const messages = getToastHistory().entries.map((e) => e.message);
    expect(messages).toEqual(["Shop front page is up again: HTTP 200"]);
    expect(getToastHistory().entries[0].kind).toBe("success");
  });

  it("records a quiet down alert with its Show monitor link (#9498)", async () => {
    showNetworkSidebar(true);
    await mount();
    await emit(result(false));
    expect(mockToast.error).not.toHaveBeenCalled();
    const [entry] = getToastHistory().entries;
    expect(entry).toMatchObject({ id: "http-monitor-mon-1", kind: "error" });
    expect(entry.link?.testId).toBe("monitor-alert-open");
  });

  it("takes an earlier down alert down when the recovery comes on screen", async () => {
    await mount();
    await emit(result(false));
    expect(mockToast.error).toHaveBeenCalledTimes(1);
    showNetworkSidebar(true);
    await emit(result(true));
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(mockToast.dismiss).toHaveBeenCalled();
    expect(toast.isActive("http-monitor-mon-1")).toBe(false);
  });

  it("toasts again once the Monitors section is folded", async () => {
    showNetworkSidebar(true);
    useSidebarSections.getState().setOpen(NETWORK_SECTIONS.monitors, false);
    await mount();
    await emit(result(false));
    expect(mockToast.error).toHaveBeenCalledTimes(1);
  });

  it("raises no toast while the HTTP monitor page is the shown tab", async () => {
    const state = useAppStore.getState();
    act(() => state.openNetworkDiagnosticTab("http-monitor"));
    await mount();
    await emit(result(false));
    expect(mockToast.error).not.toHaveBeenCalled();
  });
});

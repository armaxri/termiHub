/**
 * Tests for the "HTTP monitors" section of the Open connections panel (#1147,
 * GAP 9): running HTTP monitors were absent from the panel, contradicting its
 * "every live subsystem" mandate. The section is driven by the store's live
 * `httpMonitors` array (the single source of truth kept in sync by the Network
 * Tools sidebar / check events), listing each monitor with a per-row Stop and a
 * Kill-All wired to the stop actions.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { chooseOpenMenuItem, openRowMenuByTestId } from "@/test/monitorRowMenu";
import { openMenuEntries } from "@/test/rowMenuContract";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import type { ToastFailure } from "@/components/ui";
import type { HttpMonitorState } from "@/types/network";

// jsdom lacks the observer/pointer-capture APIs Radix Tooltip touches when it
// mounts its trigger; shim them so tooltip-wrapped controls render.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
if (!("ResizeObserver" in globalThis)) {
  (globalThis as unknown as { ResizeObserver: typeof ResizeObserverStub }).ResizeObserver =
    ResizeObserverStub;
}
if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
}

vi.mock("@/services/api", () => ({
  listSessionOwners: vi.fn(() => Promise.resolve({})),
  focusWindow: vi.fn(() => Promise.resolve()),
  listLocalSessions: vi.fn(() => Promise.resolve([])),
  listAgentSessions: vi.fn(() => Promise.resolve([])),
  closeTerminal: vi.fn(() => Promise.resolve()),
  closeAgentSession: vi.fn(() => Promise.resolve()),
  cancelConnecting: vi.fn(() => Promise.resolve(true)),
  xServerStatus: vi.fn(() =>
    Promise.resolve({ state: "absent", platform: "linux", managed: false })
  ),
  xServerStop: vi.fn(() => Promise.resolve()),
}));

const networkHttpMonitorStop = vi.fn((_id: string) => Promise.resolve());
const networkHttpMonitorStopAll = vi.fn(() => Promise.resolve());
const networkHttpMonitorList = vi.fn(() => Promise.resolve([] as HttpMonitorState[]));
const networkHttpMonitorPause = vi.fn((_id: string) => Promise.resolve());
const networkHttpMonitorResume = vi.fn((_id: string) => Promise.resolve());
vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorPause: (id: string) => networkHttpMonitorPause(id),
  networkHttpMonitorResume: (id: string) => networkHttpMonitorResume(id),
  networkHttpMonitorStop: (id: string) => networkHttpMonitorStop(id),
  networkHttpMonitorStopAll: () => networkHttpMonitorStopAll(),
  networkHttpMonitorList: () => networkHttpMonitorList(),
}));

// Every toast.failure the modal raised, so a test can press its Retry (#6903).
const toastFailures: ToastFailure[] = [];
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      failure: (f: ToastFailure) => {
        toastFailures.push(f);
      },
    },
  };
});

import { OpenConnectionsModal } from "./OpenConnectionsModal";
import { useMonitorShowRequest } from "@/components/NetworkTools/monitorShowRequest";

function monitorState(id: string, url: string, ok: boolean): HttpMonitorState {
  return {
    config: {
      id,
      url,
      intervalMs: 5000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 10000,
    },
    running: true,
    paused: false,
    lastResult: {
      monitorId: id,
      ok,
      statusCode: ok ? 200 : 503,
      latencyMs: 12,
      timestampMs: Date.now(),
    },
  };
}

function monitorSection(): HTMLElement | null {
  const title = Array.from(document.querySelectorAll(".oc-section__title")).find(
    (t) => t.textContent === "HTTP monitors"
  );
  return (title?.closest("div")?.parentElement as HTMLElement) ?? null;
}

function monitorRows(): Element[] {
  return Array.from(monitorSection()?.querySelectorAll(".oc-row") ?? []);
}

describe("OpenConnectionsModal — HTTP monitors section", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    networkHttpMonitorStop.mockClear();
    networkHttpMonitorStopAll.mockClear();
    networkHttpMonitorList.mockClear();
    networkHttpMonitorPause.mockClear();
    networkHttpMonitorResume.mockClear();
    networkHttpMonitorStop.mockImplementation(() => Promise.resolve());
    networkHttpMonitorStopAll.mockImplementation(() => Promise.resolve());
    toastFailures.length = 0;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderModal() {
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <OpenConnectionsModal open={true} onOpenChange={() => {}} />
        </TooltipProvider>
      );
    });
    await flushAsync();
  }

  it("renders a row per running monitor from the store's httpMonitors", async () => {
    useAppStore.setState({
      httpMonitors: [
        monitorState("m1", "https://up.example.com", true),
        monitorState("m2", "https://down.example.com", false),
      ],
    });

    await renderModal();

    // An unnamed monitor is titled by its URL without the scheme (#9340).
    const titles = monitorRows().map((r) => r.querySelector(".oc-row__title")?.textContent);
    expect(titles.some((t) => t?.includes("up.example.com"))).toBe(true);
    expect(titles.some((t) => t?.includes("down.example.com"))).toBe(true);
  });

  it("shows an up/down badge derived from the last result", async () => {
    useAppStore.setState({
      httpMonitors: [
        monitorState("m1", "https://up.example.com", true),
        monitorState("m2", "https://down.example.com", false),
      ],
    });

    await renderModal();

    const badges = monitorRows().map((r) => r.querySelector(".oc-row__badge")?.textContent);
    expect(badges).toContain("Up");
    expect(badges).toContain("Down");
  });

  it("stops a single monitor via networkHttpMonitorStop", async () => {
    useAppStore.setState({
      httpMonitors: [monitorState("m1", "https://up.example.com", true)],
    });

    await renderModal();

    const killBtn = document.querySelector(
      '[data-testid="http-monitor-stop-m1"]'
    ) as HTMLButtonElement;
    await act(async () => {
      killBtn.click();
    });

    expect(networkHttpMonitorStop).toHaveBeenCalledWith("m1");
  });

  it("Kill-All stops every monitor via networkHttpMonitorStopAll", async () => {
    useAppStore.setState({
      httpMonitors: [
        monitorState("m1", "https://up.example.com", true),
        monitorState("m2", "https://down.example.com", false),
      ],
    });

    await renderModal();

    const killAll = monitorSection()?.querySelector(".oc-section__kill-all") as HTMLButtonElement;
    await act(async () => {
      killAll.click();
    });

    // Bulk teardown now confirms first (#1343) — accept the dialog to proceed.
    const confirm = document.querySelector(
      '[data-testid="confirm-dialog-confirm"]'
    ) as HTMLButtonElement;
    expect(confirm).toBeTruthy();
    await act(async () => {
      confirm.click();
    });

    expect(networkHttpMonitorStopAll).toHaveBeenCalledTimes(1);
  });

  it("titles a row with the monitor's name and says why a down one fails (#9340)", async () => {
    const down = monitorState("m2", "http://127.0.0.1:65381/health", false);
    down.config.name = "Shop health";
    useAppStore.setState({
      httpMonitors: [monitorState("m1", "https://up.example.com", true), down],
    });

    await renderModal();

    const row = document.querySelector('[data-testid="open-connections-http-monitor-m2"]');
    expect(row?.querySelector(".oc-row__name")?.textContent).toBe("Shop health");
    expect(row?.textContent).not.toContain("127.0.0.1");
    expect(row?.querySelector('[data-testid="oc-row-reason"]')?.textContent).toBe(
      "HTTP 503, expected 200"
    );
    // An up one says all in its chip: no reason line.
    const up = document.querySelector('[data-testid="open-connections-http-monitor-m1"]');
    expect(up?.querySelector('[data-testid="oc-row-reason"]')).toBeNull();
  });

  it("Stop is secondary and Open shows the monitor's page (#9340)", async () => {
    const onOpenChange = vi.fn();
    const openNetworkDiagnosticTab = vi.fn();
    useAppStore.setState({
      httpMonitors: [monitorState("m1", "https://up.example.com", true)],
      openNetworkDiagnosticTab,
    });
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <OpenConnectionsModal open={true} onOpenChange={onOpenChange} />
        </TooltipProvider>
      );
    });
    await flushAsync();

    const stop = document.querySelector('[data-testid="http-monitor-stop-m1"]');
    expect(stop?.classList.contains("ui-btn--danger")).toBe(false);

    const open = document.querySelector(
      '[data-testid="http-monitor-open-m1"]'
    ) as HTMLButtonElement;
    expect(open.textContent).toBe("Open");
    await act(async () => open.click());

    expect(useMonitorShowRequest.getState().showId).toBe("m1");
    expect(openNetworkDiagnosticTab).toHaveBeenCalledWith("http-monitor");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("offers Open, Pause and Stop in the shared … menu, inside the modal (#9353)", async () => {
    useAppStore.setState({
      httpMonitors: [monitorState("m1", "https://up.example.com", true)],
    });
    await renderModal();

    const more = await openRowMenuByTestId("http-monitor-more-m1");
    expect(more.getAttribute("aria-label")).toBe("More actions for up.example.com");
    const menu = document.querySelector('[data-testid="http-monitor-menu-m1"]');
    expect(document.querySelector(".ui-modal")!.contains(menu)).toBe(true);
    expect(menu!.contains(document.activeElement)).toBe(true);
    // The run items of the monitor's sidebar row menu, in its order.
    expect(openMenuEntries()).toEqual(["Open", "Pause", "Stop"]);

    await chooseOpenMenuItem("http-monitor-menu-pause-m1");
    expect(networkHttpMonitorPause).toHaveBeenCalledWith("m1");
    expect(networkHttpMonitorList).toHaveBeenCalled();
  });

  it("offers Resume for a paused HTTP monitor in its … menu (#9353)", async () => {
    useAppStore.setState({
      httpMonitors: [{ ...monitorState("m1", "https://up.example.com", true), paused: true }],
    });
    await renderModal();

    await openRowMenuByTestId("http-monitor-more-m1");
    expect(openMenuEntries()).toEqual(["Open", "Resume", "Stop"]);
    await chooseOpenMenuItem("http-monitor-menu-start-m1");
    expect(networkHttpMonitorResume).toHaveBeenCalledWith("m1");
  });

  it("renders no HTTP monitors section when there are no monitors", async () => {
    await renderModal();
    expect(monitorSection()).toBeNull();
  });
  it("a failed stop offers a Retry that stops the same monitor again (#6903)", async () => {
    useAppStore.setState({
      httpMonitors: [monitorState("m1", "https://up.example.com", true)],
    });
    networkHttpMonitorStop.mockImplementationOnce(() => Promise.reject(new Error("busy")));
    await renderModal();

    const killBtn = document.querySelector(
      '[data-testid="http-monitor-stop-m1"]'
    ) as HTMLButtonElement;
    await act(async () => {
      killBtn.click();
    });
    await flushAsync();
    expect(toastFailures.map((f) => f.title)).toEqual(["Couldn't stop monitor"]);

    await act(async () => {
      toastFailures[0].retry?.();
    });
    await flushAsync();

    expect(networkHttpMonitorStop).toHaveBeenCalledTimes(2);
    expect(networkHttpMonitorStop).toHaveBeenLastCalledWith("m1");
    expect(toastFailures).toHaveLength(1);
  });

  it("a failed Stop all offers a Retry that stops every monitor again (#6903)", async () => {
    useAppStore.setState({
      httpMonitors: [
        monitorState("m1", "https://up.example.com", true),
        monitorState("m2", "https://down.example.com", false),
      ],
    });
    networkHttpMonitorStopAll.mockImplementationOnce(() => Promise.reject(new Error("busy")));
    await renderModal();

    const killAll = monitorSection()?.querySelector(".oc-section__kill-all") as HTMLButtonElement;
    await act(async () => {
      killAll.click();
    });
    const confirm = document.querySelector(
      '[data-testid="confirm-dialog-confirm"]'
    ) as HTMLButtonElement;
    await act(async () => {
      confirm.click();
    });
    await flushAsync();
    expect(toastFailures.map((f) => f.title)).toEqual(["Couldn't stop monitors"]);

    await act(async () => {
      toastFailures[0].retry?.();
    });
    await flushAsync();

    expect(networkHttpMonitorStopAll).toHaveBeenCalledTimes(2);
    expect(toastFailures).toHaveLength(1);
  });
});

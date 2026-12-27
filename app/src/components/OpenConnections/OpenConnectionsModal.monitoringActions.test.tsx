/**
 * Monitoring-row actions of the Open Connections panel driven through the real
 * store actions down to the mocked backend commands (#5275): setting
 * the refresh interval, pause/resume, retry, and killing one or every monitor.
 * Each action asserts the backend command it reaches and the toast the user
 * sees, on success and on failure.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ToastFailure } from "@/components/ui";
import { failureLine } from "@/test/toastFailure";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import {
  chooseOpenMenuItem,
  openMonitorRefreshSubmenu,
  openMonitorRowMenu,
} from "@/test/monitorRowMenu";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import type { MonitoringEntry } from "@/types/monitoring";
import { ensureMonitorsSubscribed } from "@/store/systemMonitorBridge";
import {
  installMonitorHarness,
  monitorsView,
  type FakeMonitorTransport,
} from "@/test/systemMonitorHarness";

// jsdom lacks the observer/pointer-capture APIs Radix touches on mount.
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

const toastError = vi.fn();
const toastSuccess = vi.fn();
const sessionMonitoringSetInterval = vi.fn<(id: string, ms: number) => Promise<void>>();
const sessionMonitoringSetPaused = vi.fn<(id: string, paused: boolean) => Promise<void>>();
const sessionMonitoringClose = vi.fn<(id: string) => Promise<void>>();
const sessionMonitoringOpen = vi.fn<(...args: unknown[]) => Promise<void>>();

vi.mock("@/services/api", () => ({
  listSessionOwners: vi.fn(() => Promise.resolve({})),
  focusWindow: vi.fn(() => Promise.resolve()),
  listLocalSessions: vi.fn(() => Promise.resolve([])),
  listAgentSessions: vi.fn(() => Promise.resolve([])),
  closeTerminal: vi.fn(() => Promise.resolve()),
  closeAgentSession: vi.fn(() => Promise.resolve()),
  cancelConnecting: vi.fn(() => Promise.resolve(true)),
  sessionMonitoringSetInterval: (id: string, ms: number) => sessionMonitoringSetInterval(id, ms),
  sessionMonitoringSetPaused: (id: string, paused: boolean) =>
    sessionMonitoringSetPaused(id, paused),
  sessionMonitoringClose: (id: string) => sessionMonitoringClose(id),
  sessionMonitoringOpen: (...args: unknown[]) => sessionMonitoringOpen(...args),
  sessionMonitoringCancel: vi.fn(() => Promise.resolve()),
  xServerStatus: vi.fn(() =>
    Promise.resolve({ state: "absent", platform: "linux", managed: false })
  ),
  xServerStop: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorStopAll: vi.fn(() => Promise.resolve()),
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      error: (m: string) => toastError(m),
      failure: (f: ToastFailure) => toastError(failureLine(f)),
      success: (m: string) => toastSuccess(m),
    },
  };
});

import { OpenConnectionsModal } from "./OpenConnectionsModal";

function monitorEntry(key: string, patch: Partial<MonitoringEntry> = {}): MonitoringEntry {
  return {
    key,
    host: key,
    monitorSessionId: `mon-${key}`,
    stats: null,
    loading: false,
    error: null,
    status: "live",
    sampleCount: 2,
    paused: false,
    intervalMs: 2000,
    ...patch,
  };
}

const KEY = "user@host:22";
const OTHER = "root@nas:22";

describe("OpenConnectionsModal — monitoring row actions reach the backend", () => {
  let container: HTMLDivElement;
  let root: Root;
  let transport: FakeMonitorTransport;
  let teardownMonitors: () => void;

  function seed(entries: MonitoringEntry[]) {
    transport.seed(monitorsView(entries));
  }

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    ({ transport, teardown: teardownMonitors } = installMonitorHarness());
    await ensureMonitorsSubscribed();
    toastError.mockClear();
    toastSuccess.mockClear();
    sessionMonitoringSetInterval.mockReset().mockResolvedValue(undefined);
    sessionMonitoringSetPaused.mockReset().mockResolvedValue(undefined);
    sessionMonitoringClose.mockReset().mockResolvedValue(undefined);
    sessionMonitoringOpen.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    teardownMonitors();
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

  async function click(testId: string) {
    const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    expect(el, `${testId} should exist`).not.toBeNull();
    await act(async () => el!.click());
    await flushAsync();
  }

  /** Open `key`'s row menu, then its refresh submenu, and pick `ms`. */
  async function pickInterval(key: string, ms: number) {
    await openMonitorRowMenu(key);
    await openMonitorRefreshSubmenu(key);
    await chooseOpenMenuItem(`monitor-interval-${key}-${ms}`);
  }

  /** Choose an item of `key`'s row menu (#9353). */
  async function choose(key: string, testId: string) {
    await openMonitorRowMenu(key);
    await chooseOpenMenuItem(testId);
  }

  it("setting the interval reconfigures the backend loop without a toast", async () => {
    seed([monitorEntry(KEY)]);
    await renderModal();

    await pickInterval(KEY, 5000);

    expect(sessionMonitoringSetInterval).toHaveBeenCalledWith(`mon-${KEY}`, 5000);
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("a failed interval change toasts the reason instead of success", async () => {
    sessionMonitoringSetInterval.mockRejectedValue(new Error("loop gone"));
    seed([monitorEntry(KEY)]);
    await renderModal();

    await pickInterval(KEY, 10000);

    expect(sessionMonitoringSetInterval).toHaveBeenCalledWith(`mon-${KEY}`, 10000);
    expect(toastError).toHaveBeenCalledWith("Couldn't set interval — loop gone");
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("Pause reaches the backend without a toast; a failed Resume toasts the reason", async () => {
    seed([monitorEntry(KEY), monitorEntry(OTHER, { paused: true, status: "paused" })]);
    await renderModal();

    await choose(KEY, `monitor-pause-${KEY}`);
    expect(sessionMonitoringSetPaused).toHaveBeenCalledWith(`mon-${KEY}`, true);
    expect(toastSuccess).not.toHaveBeenCalled();

    sessionMonitoringSetPaused.mockRejectedValueOnce(new Error("busy"));
    await choose(OTHER, `monitor-resume-${OTHER}`);
    expect(sessionMonitoringSetPaused).toHaveBeenCalledWith(`mon-${OTHER}`, false);
    expect(toastError).toHaveBeenCalledWith("Couldn't resume monitoring — busy");
  });

  it("Retry closes the stale subscription and reopens it", async () => {
    seed([monitorEntry(KEY, { status: "offline" })]);
    await renderModal();

    await choose(KEY, `monitor-retry-${KEY}`);

    expect(sessionMonitoringClose).toHaveBeenCalledWith(`mon-${KEY}`);
    expect(sessionMonitoringOpen).toHaveBeenCalledWith(KEY, KEY, 2000, expect.anything());
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("a failed Retry reopen toasts the reason", async () => {
    sessionMonitoringOpen.mockRejectedValue(new Error("host unreachable"));
    seed([monitorEntry(KEY, { status: "offline" })]);
    await renderModal();

    await choose(KEY, `monitor-retry-${KEY}`);

    expect(toastError).toHaveBeenCalledWith("Couldn't reconnect monitoring — host unreachable");
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("each monitoring row offers exactly one Stop button beside its controls (#5277, #9340)", async () => {
    seed([monitorEntry(KEY), monitorEntry(OTHER, { paused: true, status: "paused" })]);
    await renderModal();

    for (const key of [KEY, OTHER]) {
      const kill = document.querySelector<HTMLButtonElement>(`[data-testid="monitor-kill-${key}"]`);
      expect(kill, `kill button for ${key}`).not.toBeNull();
      // "Stop", secondary, as the host menu's Stop monitoring (#5750) and the
      // HTTP monitor rows say it; never a red Kill (#9340).
      expect(kill!.textContent).toBe("Stop");
      expect(kill!.classList.contains("ui-btn--danger")).toBe(false);
      expect(kill!.getAttribute("aria-label")).toBe(`Stop monitoring ${key}`);
      const row = kill!.closest(".oc-row")!;
      expect(row.querySelectorAll(".oc-row__kill")).toHaveLength(1);
      // The per-host controls stay alongside it, in the shared row menu (#9353).
      expect(row.querySelector(`[data-testid="monitor-more-${key}"]`)).not.toBeNull();
    }
  });

  it("Kill on one row closes only that host's backend session (#5277)", async () => {
    seed([monitorEntry(KEY), monitorEntry(OTHER)]);
    await renderModal();

    await click(`monitor-kill-${KEY}`);

    expect(sessionMonitoringClose).toHaveBeenCalledTimes(1);
    expect(sessionMonitoringClose).toHaveBeenCalledWith(`mon-${KEY}`);
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    // No confirmation step for a single-host kill, matching the other rows.
    expect(document.querySelector('[data-testid="confirm-dialog-confirm"]')).toBeNull();
  });

  it("a failed per-row Kill toasts the reason and leaves other hosts alone (#5277)", async () => {
    sessionMonitoringClose.mockRejectedValue(new Error("provider gone"));
    seed([monitorEntry(KEY), monitorEntry(OTHER)]);
    await renderModal();

    await click(`monitor-kill-${KEY}`);

    expect(sessionMonitoringClose).toHaveBeenCalledTimes(1);
    expect(sessionMonitoringClose).toHaveBeenCalledWith(`mon-${KEY}`);
    expect(toastError).toHaveBeenCalledWith("Couldn't stop monitoring — provider gone");
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(document.querySelector(`[data-testid="monitor-kill-${OTHER}"]`)).not.toBeNull();
  });

  it("Stop all closes every monitor's backend session", async () => {
    seed([monitorEntry(KEY), monitorEntry(OTHER)]);
    await renderModal();

    const killAll = document.querySelector(
      '[aria-label="Stop all Monitoring"]'
    ) as HTMLButtonElement;
    expect(killAll).not.toBeNull();
    await act(async () => killAll.click());
    const confirm = document.querySelector(
      '[data-testid="confirm-dialog-confirm"]'
    ) as HTMLButtonElement;
    await act(async () => confirm.click());
    await flushAsync();

    expect(sessionMonitoringClose).toHaveBeenCalledWith(`mon-${KEY}`);
    expect(sessionMonitoringClose).toHaveBeenCalledWith(`mon-${OTHER}`);
  });
});

/**
 * Tests for the per-host monitoring controls in the Open Connections panel
 * (#1233): each live monitoring row gains a Pause/Resume toggle, a refresh
 * interval selector, and — when offline — a Retry, composed from shared
 * primitives with feedback-on-every-action. The rows are driven by the store's
 * keyed `monitors` map. Since #9340 a row offers what the host menu offers in
 * the same state (`monitorMenuActions`): no Pause or interval while offline.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import {
  chooseOpenMenuItem,
  openMenuItem,
  openMonitorRefreshSubmenu,
  openMonitorRowMenu,
} from "@/test/monitorRowMenu";
import { openMenuEntries } from "@/test/rowMenuContract";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import type { MonitoringEntry } from "@/types/monitoring";
import { MONITORING_INTERVAL_OPTIONS } from "@/types/monitoring";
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

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorStopAll: vi.fn(() => Promise.resolve()),
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
}));

import { OpenConnectionsModal } from "./OpenConnectionsModal";

const KEY = "user@host:22";

function monitorEntry(patch: Partial<MonitoringEntry> = {}): MonitoringEntry {
  return {
    key: KEY,
    host: KEY,
    monitorSessionId: "sess-1",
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

function monitorSection(): HTMLElement | null {
  const title = Array.from(document.querySelectorAll(".oc-section__title")).find(
    (t) => t.textContent === "Monitoring"
  );
  return (title?.closest("div")?.parentElement as HTMLElement) ?? null;
}

describe("OpenConnectionsModal — per-host monitoring controls (#1233)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let transport: FakeMonitorTransport;
  let teardownMonitors: () => void;

  /**
   * Seed a monitor row into the authoritative `system-monitors` region (#2224 —
   * monitor state no longer lives in `appStore`). The bridge is pre-subscribed, so
   * this synchronously updates the projected view the modal reads on first render.
   */
  function seedMonitor(patch: Partial<MonitoringEntry> = {}) {
    transport.seed(monitorsView([monitorEntry(patch)]));
  }

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    ({ transport, teardown: teardownMonitors } = installMonitorHarness());
    await ensureMonitorsSubscribed();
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

  it("offers Pause and the refresh submenu in a live row's … menu", async () => {
    seedMonitor();
    await renderModal();

    expect(monitorSection()).not.toBeNull();
    // The row's own controls moved into the shared row menu (#9353).
    expect(document.querySelector(`[data-testid="monitor-pause-${KEY}"]`)).toBeNull();
    await openMonitorRowMenu(KEY);
    expect(openMenuItem(`monitor-pause-${KEY}`)).not.toBeNull();
    const interval = openMenuItem(`monitor-interval-${KEY}`);
    expect(interval).not.toBeNull();
    expect(interval!.textContent).toContain("Refresh: 2 s");
  });

  it("Pause invokes setMonitoringPaused(key, true)", async () => {
    const setMonitoringPaused = vi.fn(() => Promise.resolve());
    seedMonitor();
    useAppStore.setState({ setMonitoringPaused });
    await renderModal();

    await openMonitorRowMenu(KEY);
    await chooseOpenMenuItem(`monitor-pause-${KEY}`);
    expect(setMonitoringPaused).toHaveBeenCalledWith(KEY, true);
  });

  it("shows a Resume item (not Pause) when the entry is paused", async () => {
    seedMonitor({ paused: true, status: "paused" });
    await renderModal();

    await openMonitorRowMenu(KEY);
    expect(openMenuItem(`monitor-resume-${KEY}`)).not.toBeNull();
    expect(openMenuItem(`monitor-pause-${KEY}`)).toBeNull();
    const badge = monitorSection()?.querySelector(".oc-row__badge");
    expect(badge?.textContent).toBe("Paused");
  });

  it("shows a Retry item and error badge when the entry is offline", async () => {
    const connectMonitoring = vi.fn(() => Promise.resolve());
    const disconnectMonitoring = vi.fn(() => Promise.resolve());
    seedMonitor({ status: "offline" });
    useAppStore.setState({ connectMonitoring, disconnectMonitoring });
    await renderModal();

    const badge = monitorSection()?.querySelector(".oc-row__badge");
    expect(badge?.textContent).toBe("Offline");
    expect(badge?.classList.contains("oc-row__badge--error")).toBe(true);
    await openMonitorRowMenu(KEY);
    expect(openMenuItem(`monitor-retry-${KEY}`)).not.toBeNull();
    // Nothing is collected while offline: no Pause, no interval (#9340).
    expect(openMenuItem(`monitor-pause-${KEY}`)).toBeNull();
    expect(openMenuItem(`monitor-interval-${KEY}`)).toBeNull();

    await chooseOpenMenuItem(`monitor-retry-${KEY}`);
    // Retry tears down the stale subscription and re-subscribes (#1232/#1233).
    expect(disconnectMonitoring).toHaveBeenCalledWith(KEY);
    expect(connectMonitoring).toHaveBeenCalledWith(KEY, KEY);
  });

  it.each([
    ["parse", "remote output unreadable"],
    ["transport", "connection lost"],
    ["silent", "no data from agent"],
    [null, "connection lost"],
  ] as const)(
    "says why an offline row is offline (reason %s, #3301)",
    async (statusReason, text) => {
      seedMonitor({ status: "offline", statusReason });
      await renderModal();

      const reason = monitorSection()?.querySelector('[data-testid="oc-row-reason"]');
      expect(reason?.textContent).toBe(text);
      // The Retry affordance is kept regardless of the reason.
      await openMonitorRowMenu(KEY);
      expect(openMenuItem(`monitor-retry-${KEY}`)).not.toBeNull();
    }
  );

  it("renders the … menu and its refresh submenu inside the modal, with focus (#4347, #9353)", async () => {
    seedMonitor();
    await renderModal();

    await openMonitorRowMenu(KEY);
    const modal = document.querySelector(".ui-modal");
    expect(modal).not.toBeNull();
    const menu = document.querySelector<HTMLElement>(`[data-testid="monitor-menu-${KEY}"]`);
    expect(menu, "the row menu should be open").not.toBeNull();
    // Portaled into the modal's own content node, so the modal's pointer-events
    // lock does not make it unclickable, it stacks with the dialog surface, not
    // under the body-level scrim, and the dialog's focus trap lets it keep focus.
    expect(modal!.contains(menu)).toBe(true);
    expect(menu!.contains(document.activeElement)).toBe(true);

    await openMonitorRefreshSubmenu(KEY);
    const sub = document.querySelector<HTMLElement>(`[data-testid="monitor-interval-menu-${KEY}"]`);
    expect(sub, "the refresh submenu should be open").not.toBeNull();
    expect(modal!.contains(sub)).toBe(true);
    expect(modal!.contains(document.activeElement)).toBe(true);
    // The interval options are reachable inside the open submenu.
    expect(sub!.querySelectorAll('[role="menuitemradio"]').length).toBe(
      MONITORING_INTERVAL_OPTIONS.length
    );
  });

  it("lists the items in the host menu's order: Retry, Pause, Refresh, Stop", async () => {
    // Unavailable still collects, so it offers all four (#8334).
    seedMonitor({ status: "stale", statusReason: "silent", stats: null, sampleCount: 0 });
    await renderModal();

    await openMonitorRowMenu(KEY);
    expect(openMenuEntries().map((e) => e.replace(/(monitoring).*$/, "$1"))).toEqual([
      "Retry",
      "Pause monitoring",
      "---",
      "Refresh: 2 s",
      "---",
      "Stop monitoring",
    ]);
  });

  it("does not render a Retry item while live", async () => {
    seedMonitor({ status: "live" });
    await renderModal();
    await openMonitorRowMenu(KEY);
    expect(document.querySelector(`[data-testid="monitor-retry-${KEY}"]`)).toBeNull();
  });
});

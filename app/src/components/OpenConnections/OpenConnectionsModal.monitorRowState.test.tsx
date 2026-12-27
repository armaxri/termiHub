/**
 * Open connections' monitoring rows say the state the status bar and the host
 * menu say (#9340): a monitor that connects, reconnects or cannot collect is
 * never a green "connected"; one whose start failed is listed with its reason
 * and Retry; the refresh menu marks the Settings default, not a hard-coded one.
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
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import type { MonitoringEntry, SystemStats } from "@/types/monitoring";
import { ensureMonitorsSubscribed } from "@/store/systemMonitorBridge";
import {
  installMonitorHarness,
  monitorsView,
  type FakeMonitorTransport,
} from "@/test/systemMonitorHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";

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

setupSettingsRegion();

import { OpenConnectionsModal } from "./OpenConnectionsModal";

const KEY = "user@host:22";
const STATS = { cpuUsagePercent: 10 } as unknown as SystemStats;

function monitorEntry(patch: Partial<MonitoringEntry> = {}): MonitoringEntry {
  return {
    key: KEY,
    host: KEY,
    monitorSessionId: "sess-1",
    stats: STATS,
    loading: false,
    error: null,
    status: "live",
    statusReason: null,
    sampleCount: 2,
    paused: false,
    intervalMs: 2000,
    ...patch,
  };
}

const row = () =>
  document.querySelector<HTMLElement>(`[data-testid="open-connections-monitor-${KEY}"]`);
const chip = () => row()?.querySelector<HTMLElement>('[data-testid="oc-row-badge"]');
const reason = () => row()?.querySelector('[data-testid="oc-row-reason"]')?.textContent ?? null;
const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("OpenConnectionsModal — monitoring row state (#9340)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let transport: FakeMonitorTransport;
  let teardownMonitors: () => void;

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

  async function renderModal(entry: Partial<MonitoringEntry>) {
    transport.seed(monitorsView([monitorEntry(entry)]));
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <OpenConnectionsModal open={true} onOpenChange={() => {}} />
        </TooltipProvider>
      );
    });
    await flushAsync();
  }

  it.each([
    ["live", {}, "Live", "connected", null],
    ["connecting", { status: "connecting", stats: null }, "Connecting", "connecting", null],
    [
      "waiting",
      { status: "live", stats: null },
      "Waiting",
      "connecting",
      "the first reading is on its way",
    ],
    [
      "reconnecting",
      { status: "reconnecting", statusReason: "transport" },
      "Reconnecting",
      "reconnecting",
      "numbers frozen at the last reading",
    ],
    [
      "stale",
      { status: "stale", statusReason: "transport" },
      "Stale",
      "failing",
      "no new readings · numbers frozen at the last reading",
    ],
    [
      "unavailable",
      { status: "stale", statusReason: "silent", stats: null },
      "Unavailable",
      "failing",
      "no data from agent",
    ],
    [
      "offline",
      { status: "offline", statusReason: "parse" },
      "Offline",
      "error",
      "remote output unreadable",
    ],
  ] as const)("a %s monitor's chip and reason", async (_name, entry, word, variant, why) => {
    await renderModal(entry);
    expect(chip()?.textContent).toBe(word);
    expect(chip()?.classList.contains(`oc-row__badge--${variant}`)).toBe(true);
    expect(reason()).toBe(why);
  });

  it("never shows a non-live monitor as connected", async () => {
    for (const entry of [
      { status: "connecting" as const, stats: null },
      { status: "reconnecting" as const },
      { status: "stale" as const, statusReason: "silent" as const, stats: null },
    ]) {
      await renderModal(entry);
      expect(chip()?.classList.contains("oc-row__badge--connected")).toBe(false);
    }
  });

  it("offers Retry where the host menu does: an unavailable monitor too", async () => {
    await renderModal({ status: "stale", statusReason: "silent", stats: null });
    await openMonitorRowMenu(KEY);
    expect(openMenuItem(`monitor-retry-${KEY}`)).not.toBeNull();
  });

  it("lists a monitor whose start failed, with why and Retry", async () => {
    const connectMonitoring = vi.fn(() => Promise.resolve());
    const disconnectMonitoring = vi.fn(() => Promise.resolve());
    useAppStore.setState({ connectMonitoring, disconnectMonitoring });
    await renderModal({
      monitorSessionId: null,
      status: null,
      stats: null,
      error: "Permission denied (publickey)",
    });

    expect(row()).not.toBeNull();
    expect(chip()?.textContent).toBe("Failed");
    expect(chip()?.classList.contains("oc-row__badge--error")).toBe(true);
    expect(reason()).toBe("sign-in refused");
    // Nothing is collected: no Pause, no interval.
    await openMonitorRowMenu(KEY);
    expect(openMenuItem(`monitor-pause-${KEY}`)).toBeNull();
    expect(openMenuItem(`monitor-interval-${KEY}`)).toBeNull();

    await chooseOpenMenuItem(`monitor-retry-${KEY}`);
    expect(disconnectMonitoring).toHaveBeenCalledWith(KEY);
    expect(connectMonitoring).toHaveBeenCalledWith(KEY, KEY);
  });

  it("Stop on a failed start latches it off, as the host menu's Stop monitoring", async () => {
    const stopMonitoring = vi.fn(() => Promise.resolve());
    useAppStore.setState({ stopMonitoring });
    await renderModal({ monitorSessionId: null, status: null, stats: null, error: "timed out" });

    await act(async () => byTestId(`monitor-kill-${KEY}`)!.click());
    await flushAsync();
    expect(stopMonitoring).toHaveBeenCalledWith(KEY);
  });

  it("the … menu's Stop monitoring on a failed start latches it off too (#9353)", async () => {
    const stopMonitoring = vi.fn(() => Promise.resolve());
    useAppStore.setState({ stopMonitoring });
    await renderModal({ monitorSessionId: null, status: null, stats: null, error: "timed out" });

    await openMonitorRowMenu(KEY);
    await chooseOpenMenuItem(`monitor-menu-stop-${KEY}`);
    expect(stopMonitoring).toHaveBeenCalledWith(KEY);
  });

  it("does not list a closed monitor (its stats kept for a reconnect)", async () => {
    await renderModal({ monitorSessionId: null, status: null, error: null });
    expect(row()).toBeNull();
  });

  it("uses the host stats icon, not a stop glyph", async () => {
    await renderModal({});
    expect(row()?.querySelector(".oc-row__icon svg.lucide-monitor-stop")).toBeNull();
  });

  it("marks the Settings refresh default in the interval menu (#9209)", async () => {
    seedSettings({ monitoringIntervalMs: 5000 });
    await renderModal({});

    await openMonitorRowMenu(KEY);
    await openMonitorRefreshSubmenu(KEY);

    expect(byTestId(`monitor-interval-${KEY}-5000`)?.textContent).toBe("5 s (default)");
    expect(byTestId(`monitor-interval-${KEY}-2000`)?.textContent).toBe("2 s");
  });
});

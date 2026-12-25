/**
 * The monitor's state in the host menu and the status bar (#8334, #8335,
 * #8336):
 *
 * - The menu leads with a state line for every non-live state, Retry right
 *   under it where trying again helps, and dims frozen numbers.
 * - Pause, Refresh and the process list are hidden while nothing is collected.
 * - Offline numbers in the status bar are dimmed like stale ones.
 * - A failed start shows the failure glyph and a short reason without hovering.
 */
import { tooltipOf } from "@/test/tooltip";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import { PAUSE_DESCRIPTION, PAUSE_NO_DATA_DESCRIPTION, StatusBar } from "./StatusBar";
import type { MonitoringEntry } from "@/types/monitoring";
import type { ConnectionTypeInfo } from "@/types/connection";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import { ensureMonitorsSubscribed } from "@/store/systemMonitorBridge";
import {
  fakeMonitor,
  fakeStats,
  installMonitorHarness,
  monitorsView,
  type FakeMonitorTransport,
} from "@/test/systemMonitorHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";

vi.mock("@/components/CredentialStoreIndicator", () => ({ CredentialStoreIndicator: () => null }));
vi.mock("./PortableBadge", () => ({ PortableBadge: () => null }));
vi.mock("./UpdateIndicator", () => ({ UpdateIndicator: () => null }));
// uPlot needs a real canvas; the sparkline itself is covered by its own suite.
vi.mock("./MetricSparkline", () => ({
  MetricSparkline: ({ ariaLabel, frozen }: { ariaLabel: string; frozen?: boolean }) =>
    React.createElement("div", {
      "data-testid": "spark",
      "aria-label": ariaLabel,
      "data-frozen": frozen ? "true" : undefined,
    }),
}));

setupSettingsRegion();

const KEY = "sess-1";

let transport: FakeMonitorTransport;
let teardownMonitors: () => void;

function primeSshTab() {
  const sshType: ConnectionTypeInfo = {
    typeId: "ssh",
    displayName: "SSH",
    icon: "server",
    schema: { groups: [] } as unknown as ConnectionTypeInfo["schema"],
    capabilities: { monitoring: true, fileBrowser: true, resize: true, persistent: false },
  };
  const tab: TerminalTab = {
    id: "tab-1",
    sessionId: KEY,
    title: "ssh-host",
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: { host: "host", port: 22, username: "user" } },
    panelId: "leaf-1",
    isActive: true,
  };
  const leaf: LeafPanel = { type: "leaf", id: "leaf-1", tabs: [tab], activeTabId: "tab-1" };
  useAppStore.setState({ connectionTypes: [sshType] });
  seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
  // Every chip, swap included (#5754), so the stop proves all of them go.
  seedSettings({
    powerMonitoringEnabled: true,
    statusBarMetrics: ["cpu", "memory", "disk", "swap", "network"],
  });
}

function setMonitor(patch: Partial<MonitoringEntry> | null) {
  transport.seed(monitorsView(patch ? [fakeMonitor(KEY, { host: KEY, ...patch })] : []));
}

function setWithHistory(patch: Partial<MonitoringEntry>) {
  const stats = { ...fakeStats("host", 30), diskUsedPercent: 91 };
  const entry = fakeMonitor(KEY, {
    host: KEY,
    monitorSessionId: KEY,
    stats,
    sampleCount: 3,
    ...patch,
  });
  transport.seed({
    ...monitorsView([entry]),
    history: {
      [KEY]: [1, 2, 3].map((sampleCount) => ({ sampleCount, stats })),
    },
  });
}

describe("StatusBar — the monitor's state (#8334, #8335, #8336)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    primeSshTab();
    ({ transport, teardown: teardownMonitors } = installMonitorHarness());
    await ensureMonitorsSubscribed();
    useAppStore.setState({
      connectMonitoring: vi.fn(() => Promise.resolve()),
      disconnectMonitoring: vi.fn(async () => setMonitor(null)),
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    teardownMonitors();
  });

  async function renderStatusBar() {
    await act(async () => {
      root.render(React.createElement(TooltipProvider, null, React.createElement(StatusBar)));
    });
    await flushAsync();
  }

  function q(testId: string): Element | null {
    return document.body.querySelector(`[data-testid="${testId}"]`);
  }

  function openMenu() {
    act(() => {
      q("monitoring-host")!.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0, ctrlKey: false })
      );
    });
  }

  /** The menu's direct rows, by test id, in order (the state line first). */
  function menuOrder(): string[] {
    return Array.from(q("monitoring-menu")!.querySelectorAll("[data-testid]"))
      .map((el) => el.getAttribute("data-testid")!)
      .filter((id) =>
        [
          "monitoring-menu-state",
          "monitoring-retry-btn",
          "monitoring-sparklines",
          "monitoring-pause-btn",
          "monitoring-stop",
        ].includes(id)
      );
  }

  it("shows no state line and live tones while live", async () => {
    setWithHistory({ status: "live" });
    await renderStatusBar();
    openMenu();
    expect(q("monitoring-menu-state")).toBeNull();
    expect(q("monitoring-sparklines")!.getAttribute("data-frozen")).toBeNull();
    expect(q("monitoring-pause-btn")).not.toBeNull();
    expect(q("monitoring-refresh-trigger")).not.toBeNull();
    expect(q("monitoring-processes-open")).not.toBeNull();
  });

  it.each([
    ["stale", { status: "stale" as const, statusReason: "transport" as const }, "Stale"],
    ["reconnecting", { status: "reconnecting" as const }, "Reconnecting"],
    ["paused", { status: "paused" as const, paused: true }, "Paused"],
  ])("leads a %s menu with its state and dims the bars", async (state, patch, heading) => {
    setWithHistory(patch);
    await renderStatusBar();
    openMenu();
    const line = q("monitoring-menu-state")!;
    expect(line.getAttribute("data-state")).toBe(state);
    expect(line.textContent).toContain(heading);
    expect(line.textContent).toContain("numbers frozen at the last reading");
    expect(menuOrder()[0]).toBe("monitoring-menu-state");
    expect(q("monitoring-sparklines")!.getAttribute("data-frozen")).toBe("true");
    expect(q("monitoring-per-core")!.getAttribute("data-frozen")).toBe("true");
    // The bars drop their threshold tones: Disk 91% is neutral, not amber.
    const bars = q("monitoring-sparklines")!.querySelectorAll(".ui-progress--neutral");
    expect(bars.length).toBeGreaterThan(0);
    expect(q("monitoring-sparklines")!.querySelector(".ui-progress--warning")).toBeNull();
  });

  it("leads an offline menu with the failure line and Retry, hiding Pause and Refresh", async () => {
    setWithHistory({ status: "offline", statusReason: "transport" });
    await renderStatusBar();
    openMenu();
    const line = q("monitoring-menu-state")!;
    expect(line.getAttribute("data-state")).toBe("offline");
    expect(line.textContent).toContain("Offline — connection lost");
    expect(line.querySelector(".ui-meaning-tone--failure")).not.toBeNull();
    expect(menuOrder().slice(0, 2)).toEqual(["monitoring-menu-state", "monitoring-retry-btn"]);
    expect(q("monitoring-pause-btn")).toBeNull();
    expect(q("monitoring-resume-btn")).toBeNull();
    expect(q("monitoring-processes-open")).toBeNull();
    expect(q("monitoring-refresh-trigger")).toBeNull();
    expect(q("monitoring-stop")).not.toBeNull();
    expect(q("monitoring-sparklines")!.getAttribute("data-frozen")).toBe("true");
  });

  it("says an unsupported host cannot report, without Retry, Pause or Refresh", async () => {
    setWithHistory({ status: "offline", statusReason: "unsupported", stats: null, sampleCount: 0 });
    await renderStatusBar();
    openMenu();
    expect(q("monitoring-menu-state")!.getAttribute("data-state")).toBe("unsupported");
    expect(q("monitoring-menu")!.querySelector('[data-testid="monitoring-retry-btn"]')).toBeNull();
    expect(q("monitoring-pause-btn")).toBeNull();
    expect(q("monitoring-refresh-trigger")).toBeNull();
  });

  it("gives an unavailable monitor its reason and Retry in the menu", async () => {
    setMonitor({
      monitorSessionId: KEY,
      stats: null,
      sampleCount: 0,
      status: "stale",
      statusReason: "silent",
    });
    await renderStatusBar();
    openMenu();
    const line = q("monitoring-menu-state")!;
    expect(line.getAttribute("data-state")).toBe("unavailable");
    expect(line.textContent).toContain("no data from agent");
    const clearMonitoringError = vi.fn();
    useAppStore.setState({ clearMonitoringError });
    const retry = q("monitoring-menu")!.querySelector('[data-testid="monitoring-retry-btn"]')!;
    expect(retry.textContent).toContain("Retry");
    act(() => (retry as HTMLElement).click());
    expect(clearMonitoringError).toHaveBeenCalledWith(KEY);
  });

  it("words Pause for a monitor with no numbers yet, not 'keep the numbers' (#8441)", async () => {
    setMonitor({
      monitorSessionId: KEY,
      stats: null,
      sampleCount: 0,
      status: "stale",
      statusReason: "silent",
    });
    await renderStatusBar();
    openMenu();
    const pause = q("monitoring-pause-btn")!;
    expect(pause.querySelector(".ui-menu__description")!.textContent).toBe(
      PAUSE_NO_DATA_DESCRIPTION
    );
    expect(q("monitoring-menu")!.textContent).not.toContain(PAUSE_DESCRIPTION);
  });

  it("dims the network lines with the bars in a frozen menu (#8441)", async () => {
    setWithHistory({ status: "stale", statusReason: "transport" });
    await renderStatusBar();
    openMenu();
    const lines = q("monitoring-sparklines")!.querySelectorAll('[data-testid="spark"]');
    expect(lines.length).toBeGreaterThan(0);
    lines.forEach((line) => expect(line.getAttribute("data-frozen")).toBe("true"));
  });

  it("dims every offline metric in the status bar, with no threshold tone (#8335)", async () => {
    setWithHistory({ status: "offline", statusReason: "transport" });
    await renderStatusBar();
    for (const id of ["cpu", "mem", "disk", "swap", "net"]) {
      expect(q(`monitoring-${id}`)!.className).toContain("monitoring-status__stat--stale");
    }
  });

  it("shows a failed start with the failure glyph, a short reason and Retry (#8336)", async () => {
    setMonitor({
      monitorSessionId: null,
      stats: null,
      status: null,
      error: "Permission denied (publickey): cannot open exec channel",
    });
    await renderStatusBar();
    const chip = q("monitoring-error")!;
    expect(chip.textContent).toBe("Monitoring failed · sign-in refused");
    expect(tooltipOf(chip)).toBe("Permission denied (publickey): cannot open exec channel");
    const icon = q("monitoring-error-icon")!;
    expect(icon.getAttribute("class")).toContain("ui-meaning-tone--failure");
    expect(q("monitoring-retry-btn")!.textContent).toContain("Retry");
  });
});

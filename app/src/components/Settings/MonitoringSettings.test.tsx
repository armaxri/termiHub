import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import type { AppSettings } from "@/types/connection";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { MonitoringSettings, POWER_MONITORING_HELP } from "./MonitoringSettings";

setupSettingsRegion();

let container: HTMLDivElement;
let root: Root;

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("MonitoringSettings copy (#5930)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({ updateSettings: vi.fn((_s: AppSettings) => Promise.resolve()) });
    seedSettings({ powerMonitoringEnabled: true });
    act(() => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <MonitoringSettings />
        </TooltipProvider>
      );
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("no longer claims that turning it off disconnects sessions", () => {
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/disconnects active sessions/i);
    expect(text).not.toMatch(/SSH agent connections/);
  });

  it("names SSH connections in the one-line hint", () => {
    expect(q("settings-power-monitoring-hint")!.textContent).toBe(
      "Show CPU, memory, disk and network for SSH connections."
    );
    // Nothing about power is collected (#9209).
    expect(q("settings-power-monitoring-hint")!.textContent).not.toMatch(/power/i);
    expect(q("settings-monitoring-remote-description")!.textContent).toBe(
      "Default for new SSH connections. Each connection can override it in its SSH settings."
    );
  });

  it("says behind the '?' that only the monitor stops and sessions stay connected", () => {
    const help = q("settings-power-monitoring-help");
    expect(help).not.toBeNull();
    expect(help!.getAttribute("aria-label")).toBe("More about host monitoring");
    expect(POWER_MONITORING_HELP).toMatch(/stops the host monitor/);
    expect(POWER_MONITORING_HELP).toMatch(/stay connected/);
  });
});

describe("MonitoringSettings default markers (#7893)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({ updateSettings: vi.fn((_s: AppSettings) => Promise.resolve()) });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function renderPage() {
    act(() => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <MonitoringSettings />
        </TooltipProvider>
      );
    });
  }

  it("marks every monitoring setting at its default", () => {
    seedSettings({ powerMonitoringEnabled: true });
    renderPage();
    expect(q("toggle-power-monitoring-default")).not.toBeNull();
    expect(q("toggle-monitor-local-shells-default")).not.toBeNull();
    expect(q("settings-status-bar-metrics-default")).not.toBeNull();
  });

  it("offers Reset for changed settings", () => {
    seedSettings({
      powerMonitoringEnabled: false,
      monitorLocalShells: true,
      statusBarMetrics: ["cpu"],
    });
    renderPage();
    expect(q("toggle-power-monitoring-reset")).not.toBeNull();
    expect(q("toggle-monitor-local-shells-reset")).not.toBeNull();
    expect(q("settings-status-bar-metrics-reset")).not.toBeNull();
  });

  it("counts the default chips stored explicitly as the default", () => {
    seedSettings({ statusBarMetrics: ["network", "disk", "memory", "cpu"] });
    renderPage();
    expect(q("settings-status-bar-metrics-default")).not.toBeNull();
  });
});

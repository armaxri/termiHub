/** Severity thresholds (#9205), refresh default (#9209) and host alerts (#9206). */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import type { AppSettings } from "@/types/connection";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { MonitoringReadingsFields } from "./MonitoringReadingsFields";

setupSettingsRegion();

let container: HTMLDivElement;
let root: Root;
let updateSettings: ReturnType<typeof vi.fn<(s: AppSettings) => Promise<void>>>;

function render(settings: Partial<AppSettings> = {}) {
  seedSettings({ powerMonitoringEnabled: true, fileBrowserEnabled: true, ...settings });
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <MonitoringReadingsFields />
      </TooltipProvider>
    );
  });
}

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const checked = (id: string) => q(id)!.getAttribute("aria-checked") === "true";

describe("MonitoringReadingsFields", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    updateSettings = vi.fn((_s: AppSettings) => Promise.resolve());
    useAppStore.setState({ updateSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows the severity thresholds at 90% and 95% by default (#9205)", () => {
    render();
    expect((q("settings-monitoring-warn-percent-input") as HTMLInputElement).value).toBe("90");
    expect((q("settings-monitoring-critical-percent-input") as HTMLInputElement).value).toBe("95");
  });

  it("shows stored thresholds and the refresh default (#9205, #9209)", () => {
    render({
      monitoringWarnPercent: 60,
      monitoringCriticalPercent: 80,
      monitoringIntervalMs: 10000,
    });
    expect((q("settings-monitoring-warn-percent-input") as HTMLInputElement).value).toBe("60");
    expect((q("settings-monitoring-critical-percent-input") as HTMLInputElement).value).toBe("80");
    expect(q("settings-monitoring-interval")!.textContent).toContain("10 s");
  });

  it("names the metrics that alert, and says CPU does not (#9342)", () => {
    render();
    expect(q("settings-monitoring-critical-percent-hint")!.textContent).toContain(
      "Memory, disk or swap"
    );
    const hint = q("settings-monitoring-host-alerts-hint")!.textContent;
    expect(hint).toContain("memory, disk or swap");
    expect(hint).toContain("CPU does not alert");
  });

  it("turns host alerts off (#9206)", () => {
    render();
    expect(checked("toggle-monitoring-host-alerts")).toBe(true);
    act(() => q("toggle-monitoring-host-alerts")!.click());
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ monitoringHostAlerts: false }),
      expect.objectContaining({ retry: expect.any(Function) })
    );
  });
});

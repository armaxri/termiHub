/**
 * One severity scale in the status bar (#9205), the Disk chip naming its
 * filesystem (#9209) and the monitoring-attention chip for background hosts
 * (#9206).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import { StatusBar } from "./StatusBar";
import type { AppSettings, ConnectionTypeInfo } from "@/types/connection";
import type { SystemStats } from "@/types/monitoring";
import { useHostMonitorAlerts } from "./hostMonitorAlerts";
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
import { statusBarCountForms } from "@/test/statusBarCount";
import { useMonitorDownAlerts } from "@/components/NetworkTools/monitorDownAlerts";

vi.mock("@/components/CredentialStoreIndicator", () => ({ CredentialStoreIndicator: () => null }));
vi.mock("./PortableBadge", () => ({ PortableBadge: () => null }));
vi.mock("./UpdateIndicator", () => ({ UpdateIndicator: () => null }));

setupSettingsRegion();

const KEY = "sess-1";

let transport: FakeMonitorTransport;
let teardownMonitors: () => void;

function primeTab(kind: "ssh" | "local", extraConfig: Record<string, unknown> = {}) {
  const type: ConnectionTypeInfo = {
    typeId: kind,
    displayName: kind === "ssh" ? "SSH" : "Local shell",
    icon: "server",
    schema: { groups: [] } as unknown as ConnectionTypeInfo["schema"],
    capabilities: { monitoring: true, fileBrowser: true, resize: true, persistent: false },
  };
  const tab: TerminalTab = {
    id: "tab-1",
    sessionId: KEY,
    title: kind === "ssh" ? "ssh-host" : "zsh",
    connectionType: kind,
    contentType: "terminal",
    config:
      kind === "ssh"
        ? { type: "ssh", config: { host: "host", port: 22, username: "user", ...extraConfig } }
        : { type: "local", config: { shell: "zsh", ...extraConfig } },
    panelId: "leaf-1",
    isActive: true,
  };
  const leaf: LeafPanel = { type: "leaf", id: "leaf-1", tabs: [tab], activeTabId: "tab-1" };
  useAppStore.setState({ connectionTypes: [type] });
  seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
}

describe("StatusBar — severity, disk mount and host attention", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useHostMonitorAlerts.setState({ hosts: [] });
    useMonitorDownAlerts.setState({ downIds: [] });
    ({ transport, teardown: teardownMonitors } = installMonitorHarness());
    await ensureMonitorsSubscribed();
    useAppStore.setState({ connectMonitoring: vi.fn(() => Promise.resolve()) });
    primeTab("ssh");
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    teardownMonitors();
  });

  async function render(settings: Partial<AppSettings>, stats: Partial<SystemStats>) {
    seedSettings({ powerMonitoringEnabled: true, ...settings });
    transport.seed(
      monitorsView([
        fakeMonitor(KEY, {
          host: "host",
          monitorSessionId: KEY,
          stats: { ...fakeStats("host", 30), ...stats },
          sampleCount: 3,
        }),
      ])
    );
    await act(async () => {
      root.render(React.createElement(TooltipProvider, null, React.createElement(StatusBar)));
    });
    await flushAsync();
  }

  const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it("colours a 91% disk amber and a 75% memory plain, as the host menu does", async () => {
    await render({}, { diskUsedPercent: 91, memoryUsedPercent: 75 });
    expect(q("monitoring-disk")!.className).toContain("monitoring-status__stat--warning");
    expect(q("monitoring-mem")!.className).toContain("monitoring-status__stat--normal");
  });

  it("respects custom thresholds from Settings ▸ Monitoring", async () => {
    await render(
      { monitoringWarnPercent: 60, monitoringCriticalPercent: 70 },
      { diskUsedPercent: 75, memoryUsedPercent: 65 }
    );
    expect(q("monitoring-disk")!.className).toContain("monitoring-status__stat--critical");
    expect(q("monitoring-mem")!.className).toContain("monitoring-status__stat--warning");
  });

  it("names the disk's filesystem", async () => {
    await render({}, { diskMount: "/System/Volumes/Data" });
    expect(q("monitoring-disk")!.getAttribute("aria-label")).toContain("Disk (Data) 40%");
  });

  it("reads a disk without a mount (an older agent) as /", async () => {
    await render({}, {});
    expect(q("monitoring-disk")!.getAttribute("aria-label")).toContain("Disk (/) 40%");
  });

  it("shows a background host that needs a look, but not the one in front", async () => {
    useHostMonitorAlerts.setState({
      hosts: [
        { key: "other", host: "build-box-01", reason: "critical", metric: "disk", value: 97 },
        { key: KEY, host: "host", reason: "offline" },
      ],
    });
    await render({}, {});
    const chip = q("monitoring-attention")!;
    expect(chip.textContent).toContain("1 host needs a look");
    expect(chip.getAttribute("data-status-warning")).toBe("true");
  });

  /** Open the attention chip's menu and read each host line's glyph meaning. */
  function attentionMenuGlyph(key: string): string | null | undefined {
    act(() => {
      q("monitoring-attention")!.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0, ctrlKey: false })
      );
    });
    const line = document.body.querySelector(`[data-testid="monitoring-attention-host-${key}"]`);
    return line?.querySelector("[data-meaning]")?.getAttribute("data-meaning");
  }

  const dotTone = (tone: string) =>
    q("monitoring-attention-dot")!.classList.contains(`attention-mark--${tone}`);

  it("shows an offline host as a warning on the dot and its menu line, as its toast (#9342)", async () => {
    useHostMonitorAlerts.setState({
      hosts: [{ key: "other", host: "build-box-01", reason: "offline" }],
    });
    await render({}, {});
    // The chip's AttentionMark: the amber triangle, never a dot told by colour (#9495).
    expect(dotTone("notice")).toBe(true);
    expect(q("monitoring-attention-dot")!.getAttribute("data-icon")).toBe("warning");
    expect(attentionMenuGlyph("other")).toBe("warning");
  });

  it("shows a critical host as a failure on the dot and its menu line (#9342)", async () => {
    useHostMonitorAlerts.setState({
      hosts: [
        { key: "other", host: "build-box-01", reason: "critical", metric: "disk", value: 97 },
      ],
    });
    await render({}, {});
    expect(dotTone("error")).toBe(true);
    expect(q("monitoring-attention-dot")!.getAttribute("data-icon")).toBe("failure");
    expect(attentionMenuGlyph("other")).toBe("failure");
  });

  it("keeps the host count when every host is only in doubt (#9915)", async () => {
    useHostMonitorAlerts.setState({
      hosts: [
        { key: "a", host: "build-box-01", reason: "offline" },
        { key: "b", host: "build-box-02", reason: "offline" },
      ],
    });
    await render({}, {});
    expect(statusBarCountForms(q("monitoring-attention")!)).toEqual({
      full: "2 hosts need a look",
      short: "2",
    });
  });

  it("shrinks to the down monitor, not the hosts, beside its red mark (#9915)", async () => {
    useHostMonitorAlerts.setState({
      hosts: [
        { key: "a", host: "build-box-01", reason: "offline" },
        { key: "b", host: "build-box-02", reason: "offline" },
      ],
    });
    // Listed before the monitor list loads, so it counts as down.
    useMonitorDownAlerts.setState({ downIds: ["shop"] });
    await render({}, {});
    expect(dotTone("error")).toBe(true);
    expect(statusBarCountForms(q("monitoring-attention")!)).toEqual({
      full: "2 hosts need a look · 1 monitor down",
      short: "1",
    });
  });

  it("shrinks to the critical hosts beside the red mark (#9915)", async () => {
    useHostMonitorAlerts.setState({
      hosts: [
        { key: "a", host: "build-box-01", reason: "offline" },
        { key: "b", host: "build-box-02", reason: "critical", metric: "disk", value: 97 },
        { key: "c", host: "build-box-03", reason: "critical", metric: "disk", value: 98 },
      ],
    });
    await render({}, {});
    expect(statusBarCountForms(q("monitoring-attention")!)).toEqual({
      full: "3 hosts need a look",
      short: "2",
    });
  });

  it("shows no attention chip when host alerts are off", async () => {
    useHostMonitorAlerts.setState({
      hosts: [{ key: "other", host: "build-box-01", reason: "offline" }],
    });
    await render({ monitoringHostAlerts: false }, {});
    expect(q("monitoring-attention")).toBeNull();
  });
});

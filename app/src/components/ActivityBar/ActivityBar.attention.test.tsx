/**
 * One attention vocabulary on the activity bar (#6901): the Plugins button
 * counts waiting plugin updates with an amber badge, Network tools keeps its
 * red down-monitor badge, and the gear and its "Updates" item carry the app
 * update's dot, so a hidden status bar does not hide an update.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { usePluginUpdateStore } from "@/plugins/pluginUpdateStore";
import { useMonitorDownAlerts } from "@/components/NetworkTools/monitorDownAlerts";
import { useServicesSeen } from "@/components/ServicesSidebar/servicesAttention";
import { useAgentFailures } from "@/components/Sidebar/agentAttention";
import { seedAgentsRegion, setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { TunnelConfig } from "@/types/tunnel";
import type { InstalledPlugin, PluginIndexEntryView } from "@/types/plugin";
import type { UpdateInfo } from "@/types/connection";
import { withTooltip } from "@/test/tooltip";
import { ActivityBar } from "./ActivityBar";

vi.mock("@/components/OpenConnections/OpenConnectionsModal", () => ({
  OpenConnectionsModal: () => null,
}));
vi.mock("@/hooks/useAppInfo", () => ({
  useAppInfo: () => null,
  loadAppInfo: vi.fn(),
}));

const UPDATE: UpdateInfo = {
  available: true,
  latestVersion: "1.2.0",
  releaseUrl: "https://example.invalid/r",
  releaseNotes: "",
  isSecurity: false,
  channel: "stable",
  outcome: "updateAvailable",
  installMethod: "inApp",
};

function plugin(id: string): InstalledPlugin {
  return {
    manifest: {
      id,
      name: id,
      version: "1.0.0",
      author: "",
      description: "",
      license: "MIT",
      apiVersion: "1.0",
      platforms: ["macos"],
      permissions: [],
      extensions: {},
    },
    state: "active",
    installedAt: 0,
  };
}

const offer = (id: string) =>
  ({
    entry: { id, version: "2.0.0" },
    installedVersion: "1.0.0",
  }) as unknown as PluginIndexEntryView;

setupAgentsRegion();

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
  usePluginUpdateStore.setState({ entries: {}, indexOffers: {} });
  useMonitorDownAlerts.setState({ downIds: [] });
  useServicesSeen.setState({ seen: [] });
  useAgentFailures.setState({ dropped: [], seen: [] });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const el = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function render(): void {
  act(() => {
    root.render(withTooltip(<ActivityBar />));
  });
}

async function openGearMenu(): Promise<void> {
  const trigger = el("activity-bar-settings")!;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
    );
  });
  for (let i = 0; i < 20 && !el("settings-menu-updates"); i++) {
    await act(async () => {
      await nextFrame();
    });
  }
}

describe("activity bar attention (#6901)", () => {
  it("counts waiting plugin updates on the Plugins button, amber", () => {
    useAppStore.setState({ plugins: [plugin("a"), plugin("b"), plugin("c")] });
    render();
    expect(el("activity-bar-badge-plugins")).toBeNull();
    expect(el("activity-bar-plugins")!.getAttribute("aria-label")).toBe("Plugins");

    act(() => usePluginUpdateStore.setState({ indexOffers: { a: offer("a"), c: offer("c") } }));
    const badge = el("activity-bar-badge-plugins")!;
    expect(badge.textContent).toBe("2");
    expect(badge.dataset.tone).toBe("notice");
    expect(badge.classList.contains("activity-bar__badge--notice")).toBe(true);
    // Its mark is the triangle, so amber is not the only difference (#9495).
    expect(badge.querySelector(".attention-mark")!.getAttribute("data-icon")).toBe("warning");
    // The badge is hidden from assistive tech; the button's name says it.
    expect(el("activity-bar-plugins")!.getAttribute("aria-label")).toBe(
      "Plugins, 2 updates available"
    );
  });

  it("counts a failed plugin on the Plugins button, red, as the chip does (#9853)", () => {
    useAppStore.setState({
      plugins: [{ ...plugin("a"), state: "error" }, plugin("b")],
    });
    render();
    const badge = el("activity-bar-badge-plugins")!;
    expect(badge.textContent).toBe("1");
    expect(badge.dataset.tone).toBe("error");
    expect(badge.querySelector(".attention-mark")!.getAttribute("data-icon")).toBe("failure");
    expect(el("activity-bar-plugins")!.getAttribute("aria-label")).toBe("Plugins, 1 failed");
  });

  it("counts a plugin the host switched off after crashes, red (#9853)", () => {
    useAppStore.setState({
      plugins: [{ ...plugin("a"), state: "disabled", errorMessage: "Disabled after 3 crashes" }],
    });
    render();
    const badge = el("activity-bar-badge-plugins")!;
    expect(badge.dataset.tone).toBe("error");
    expect(el("activity-bar-plugins")!.getAttribute("aria-label")).toBe("Plugins, 1 crashed");
  });

  it("counts a blocked plugin with its updates, amber (#9853)", () => {
    const blocked: InstalledPlugin = {
      ...plugin("a"),
      state: "error",
      errorMessage: "native plugins are disabled",
      manifest: {
        ...plugin("a").manifest,
        extensions: {
          terminalBackend: { connectionType: "x", displayName: "X", configSchema: {} },
        } as InstalledPlugin["manifest"]["extensions"],
      },
    };
    useAppStore.setState({ plugins: [blocked, plugin("b")] });
    usePluginUpdateStore.setState({ indexOffers: { b: offer("b") } });
    render();
    const badge = el("activity-bar-badge-plugins")!;
    expect(badge.textContent).toBe("2");
    expect(badge.dataset.tone).toBe("notice");
    expect(badge.querySelector(".attention-mark")!.getAttribute("data-icon")).toBe("warning");
    expect(el("activity-bar-plugins")!.getAttribute("aria-label")).toBe(
      "Plugins, 1 blocked, 1 update available"
    );
  });

  it("keeps the down-monitor badge red", () => {
    useMonitorDownAlerts.setState({ downIds: ["m1"] });
    render();
    const badge = el("activity-bar-badge-network-tools")!;
    expect(badge.dataset.tone).toBe("error");
    expect(badge.classList.contains("activity-bar__badge--error")).toBe(true);
    expect(badge.querySelector(".attention-mark")!.getAttribute("data-icon")).toBe("failure");
  });

  it("has no gear dot without an update", () => {
    render();
    expect(el("activity-bar-settings-dot")).toBeNull();
    expect(el("activity-bar-settings")!.getAttribute("aria-label")).toBe("Settings");
  });

  it("puts the update's dot on the gear and its Updates item", async () => {
    useAppStore.setState({ updateInfo: UPDATE, updateCheckState: "available" });
    render();
    const dot = el("activity-bar-settings-dot")!;
    expect(dot.classList.contains("attention-mark--notice")).toBe(true);
    expect(el("activity-bar-settings")!.getAttribute("aria-label")).toBe(
      "Settings, update available"
    );

    await openGearMenu();
    const itemDot = el("updates-menu-dot")!;
    expect(el("settings-menu-updates")!.contains(itemDot)).toBe(true);
    expect(itemDot.getAttribute("aria-label")).toBe("Update available");
  });

  it("opens Settings ▸ Updates from its Updates item, never a dialog (#9373)", async () => {
    const openSettingsTab = vi.fn();
    const openOverlayView = vi.fn();
    useAppStore.setState({ openSettingsTab, openOverlayView });
    render();
    await openGearMenu();
    await act(async () => {
      el("settings-menu-updates")!.click();
    });
    expect(openSettingsTab).toHaveBeenCalledWith({ category: "updates" });
    expect(openOverlayView).not.toHaveBeenCalled();
  });

  it("says a restart is left, and a security update in red", () => {
    useAppStore.setState({
      updateInfo: UPDATE,
      updateCheckState: "available",
      appUpdateInstall: { phase: "ready", version: "1.2.0", downloaded: 100, total: 100 },
    });
    render();
    expect(el("activity-bar-settings")!.getAttribute("aria-label")).toBe(
      "Settings, restart to update"
    );

    act(() =>
      useAppStore.setState({
        updateInfo: { ...UPDATE, isSecurity: true },
        appUpdateInstall: { phase: "idle", version: null, downloaded: 0, total: null },
      })
    );
    expect(el("activity-bar-settings-dot")!.classList.contains("attention-mark--error")).toBe(true);
    expect(el("activity-bar-settings")!.getAttribute("aria-label")).toBe(
      "Settings, security update available"
    );
  });
});

describe("Services activity-bar badge (#7091)", () => {
  const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
  const tunnel = (id: string): TunnelConfig => ({
    id,
    name: id,
    sshConnectionId: "conn",
    tunnelType: { type: "dynamic", config: { localHost: "127.0.0.1", localPort: 1080 } },
    autoStart: false,
    reconnectOnDisconnect: false,
  });
  const states = (...statuses: string[]) =>
    Object.fromEntries(statuses.map((status, i) => [`t${i}`, { status, stats: STATS }])) as never;
  const button = () => el("activity-bar-services")!;
  const badge = () => el("activity-bar-badge-services");

  beforeEach(() => {
    useAppStore.setState({
      sidebarView: "connections",
      tunnels: ["t0", "t1", "t2"].map(tunnel),
      tunnelStates: states("connected", "connected", "connected"),
    });
  });

  it("has no badge while every service runs", () => {
    render();
    expect(badge()).toBeNull();
    expect(button().getAttribute("aria-label")).toBe("Services");
  });

  it("counts failed tunnels in red, and the name says them", () => {
    useAppStore.setState({ tunnelStates: states("error", "error", "error") });
    render();
    expect(badge()!.textContent).toBe("3");
    expect(badge()!.dataset.tone).toBe("error");
    expect(badge()!.getAttribute("aria-hidden")).toBe("true");
    expect(button().getAttribute("aria-label")).toBe("Services, 3 errors");
  });

  it("is amber for what is not reachable, and has none for a reconnect", () => {
    useAppStore.setState({ tunnelStates: states("notReachable", "connected", "connected") });
    render();
    expect(badge()!.dataset.tone).toBe("notice");
    expect(button().getAttribute("aria-label")).toBe("Services, 1 offline");

    act(() => useAppStore.setState({ tunnelStates: states("reconnecting", "connected") }));
    expect(badge()).toBeNull();
  });

  it("goes when the failure is resolved", () => {
    useAppStore.setState({ tunnelStates: states("error", "connected", "connected") });
    render();
    expect(badge()!.textContent).toBe("1");
    act(() =>
      useAppStore.setState({ tunnelStates: states("connected", "connected", "connected") })
    );
    expect(badge()).toBeNull();
    expect(button().getAttribute("aria-label")).toBe("Services");
  });

  it("goes once the Services view showed it, and comes back for a new failure", () => {
    useAppStore.setState({ tunnelStates: states("error", "connected", "connected") });
    render();
    expect(badge()).not.toBeNull();

    // Opening the view acknowledges what it shows.
    act(() => useAppStore.setState({ sidebarView: "services", sidebarCollapsed: false }));
    expect(badge()).toBeNull();
    act(() => useAppStore.setState({ sidebarView: "connections" }));
    expect(badge()).toBeNull();

    // A second tunnel fails while the view is closed: only it is counted.
    act(() => useAppStore.setState({ tunnelStates: states("error", "error", "connected") }));
    expect(badge()!.textContent).toBe("1");
    expect(button().getAttribute("aria-label")).toBe("Services, 1 error");
  });
});

describe("Connections activity-bar badge (#7128)", () => {
  const agent = (
    id: string,
    connectionState: RemoteAgentDefinition["connectionState"],
    lastError?: string
  ) => ({ id, name: id, connectionState, lastError }) as RemoteAgentDefinition;
  const button = () => el("activity-bar-connections")!;
  const badge = () => el("activity-bar-badge-connections");

  beforeEach(() => {
    useAppStore.setState({ sidebarView: "services", sidebarCollapsed: false });
  });

  it("has no badge for agents that are up or only not connected", () => {
    seedAgentsRegion({
      remoteAgents: [
        agent("a", "connected"),
        agent("b", "disconnected"),
        agent("c", "reconnecting"),
      ],
    });
    render();
    expect(badge()).toBeNull();
    expect(button().getAttribute("aria-label")).toBe("Connections");
  });

  it("counts agents whose connection failed, in red, and the name says them", () => {
    seedAgentsRegion({
      remoteAgents: [agent("a", "disconnected", "timed out"), agent("b", "disconnected")],
    });
    useAgentFailures.setState({ dropped: ["b"] });
    render();
    expect(badge()!.textContent).toBe("2");
    expect(badge()!.dataset.tone).toBe("error");
    expect(button().getAttribute("aria-label")).toBe("Connections, 2 agents failed");
  });

  it("goes when the agent connects again", () => {
    seedAgentsRegion({ remoteAgents: [agent("a", "disconnected", "timed out")] });
    render();
    expect(badge()!.textContent).toBe("1");
    act(() => seedAgentsRegion({ remoteAgents: [agent("a", "connected")] }));
    expect(badge()).toBeNull();
  });

  it("goes once the Connections view showed it, and comes back for a new failure", () => {
    seedAgentsRegion({
      remoteAgents: [agent("a", "disconnected", "timed out"), agent("b", "connected")],
    });
    render();
    expect(badge()).not.toBeNull();

    act(() => useAppStore.setState({ sidebarView: "connections" }));
    expect(badge()).toBeNull();
    act(() => useAppStore.setState({ sidebarView: "services" }));
    expect(badge()).toBeNull();

    act(() =>
      seedAgentsRegion({
        remoteAgents: [agent("a", "disconnected", "timed out"), agent("b", "disconnected", "x")],
      })
    );
    expect(badge()!.textContent).toBe("1");
    expect(button().getAttribute("aria-label")).toBe("Connections, 1 agent failed");
  });
});

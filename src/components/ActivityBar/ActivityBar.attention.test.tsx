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

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
  usePluginUpdateStore.setState({ entries: {}, indexOffers: {} });
  useMonitorDownAlerts.setState({ downIds: [] });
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
    // The badge is hidden from assistive tech; the button's name says it.
    expect(el("activity-bar-plugins")!.getAttribute("aria-label")).toBe(
      "Plugins, 2 updates available"
    );
  });

  it("keeps the down-monitor badge red", () => {
    useMonitorDownAlerts.setState({ downIds: ["m1"] });
    render();
    const badge = el("activity-bar-badge-network-tools")!;
    expect(badge.dataset.tone).toBe("error");
    expect(badge.classList.contains("activity-bar__badge--error")).toBe(true);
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
    expect(dot.classList.contains("status-dot--notice")).toBe(true);
    expect(el("activity-bar-settings")!.getAttribute("aria-label")).toBe(
      "Settings, update available"
    );

    await openGearMenu();
    const itemDot = el("updates-menu-dot")!;
    expect(el("settings-menu-updates")!.contains(itemDot)).toBe(true);
    expect(itemDot.getAttribute("aria-label")).toBe("Update available");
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
    expect(el("activity-bar-settings-dot")!.classList.contains("status-dot--error")).toBe(true);
    expect(el("activity-bar-settings")!.getAttribute("aria-label")).toBe(
      "Settings, security update available"
    );
  });
});

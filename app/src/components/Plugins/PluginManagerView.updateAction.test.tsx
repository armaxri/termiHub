/**
 * #9307: a plugin row with an update offers it in its menu, as an agent row
 * offers Update agent…, and a plugin that declares settings offers Settings…;
 * a failed update check draws the shared failure mark, not a red dot told from
 * the amber update dot by colour alone, and says why under the row with Retry.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import React from "react";
import { useAppStore } from "@/store/appStore";
import type { InstalledPlugin } from "@/types/plugin";
import { withTooltip } from "@/test/tooltip";
import { usePluginUpdateStore, type PluginUpdateEntry } from "@/plugins/pluginUpdateStore";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { chooseMenuItem, expectOneRowMenu, rightClick } from "@/test/rowMenuContract";
import { PluginManagerView } from "./PluginManagerView";

const checkUpdatesMock = vi.fn();
const downloadMock = vi.fn();
const reviewMock = vi.fn();

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@/services/api", () => ({
  previewPlugin: vi.fn(),
  assessPluginTrust: vi.fn(),
  checkPluginUpdates: (...a: unknown[]) => checkUpdatesMock(...a),
  fetchPluginIndex: vi.fn().mockResolvedValue({
    url: "https://idx",
    isDefault: true,
    signature: "verified",
    entries: [],
  }),
  downloadPluginUpdate: (...a: unknown[]) => downloadMock(...a),
  downloadPluginFromIndex: vi.fn(),
}));
vi.mock("./pluginDownloadReview", () => ({
  reviewDownloadedPackage: (...a: unknown[]) => reviewMock(...a),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

function plugin(id: string, name: string, extra: Partial<InstalledPlugin["manifest"]> = {}) {
  const p: InstalledPlugin = {
    manifest: {
      id,
      name,
      version: "1.0.0",
      author: "author",
      description: "desc",
      license: "MIT",
      apiVersion: "1.0",
      platforms: ["macos"],
      permissions: ["terminal"],
      extensions: { terminalBackend: { connectionType: id, displayName: name, configSchema: {} } },
      updateUrl: `https://example.com/${id}/update.json`,
      ...extra,
    },
    state: "active",
    installedAt: 1,
  };
  return p;
}

const UPDATE: PluginUpdateEntry = {
  phase: "checked",
  outcome: {
    pluginId: "k8s",
    installedVersion: "1.0.0",
    latestVersion: "1.1.0",
    status: "updateAvailable",
    downloadUrl: "https://example.com/k8s.termihub-plugin",
    sha256: "0".repeat(64),
    minHostAbi: "1.0",
  },
};
const FAILED: PluginUpdateEntry = { phase: "error", error: "server returned 404" };

let container: HTMLDivElement;
let root: Root;
const openSettingsTab = vi.fn();
const selectPlugin = vi.fn();

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const row = (id: string) => byTestId(`plugin-row-${id}`)!;

function render() {
  act(() => root.render(withTooltip(React.createElement(PluginManagerView))));
}

describe("plugin row update action and failed check (#9307)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({
      plugins: [
        plugin("k8s", "Kubernetes Exec"),
        plugin("docker", "Docker Exec", {
          settings: { ns: { type: "string", default: "", description: "" } },
        }),
      ],
      openSettingsTab,
      selectPlugin,
    });
    usePluginUpdateStore.setState({
      entries: { k8s: UPDATE, docker: FAILED },
      indexOffers: {},
      indexError: null,
    });
    render();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("leads with Update to vX… above Check for update, in the agent order", () => {
    expect(expectOneRowMenu(row("k8s"))).toEqual([
      "Switch off",
      "Update to v1.1.0…",
      "Check for update",
      "---",
      "Uninstall…Delete",
    ]);
  });

  it("draws Update to vX… with the glyph of an agent's Update agent…", () => {
    rightClick(row("k8s"));
    const item = byTestId("plugin-menu-update-k8s")!;
    const glyph = document.createElement("div");
    act(() => createRoot(glyph).render(React.createElement(MEANING_ICONS.update, { size: 12 })));
    const expected = glyph.querySelector("svg")!.getAttribute("class");
    expect(item.querySelector("svg")!.getAttribute("class")).toBe(expected);
  });

  it("Update to vX… runs the detail panel's download and opens the install dialog", async () => {
    downloadMock.mockResolvedValue("/tmp/k8s.termihub-plugin");
    reviewMock.mockReturnValue(new Promise(() => {}));
    rightClick(row("k8s"));
    await act(async () => chooseMenuItem("plugin-menu-update-k8s"));
    expect(downloadMock).toHaveBeenCalledWith("k8s");
    expect(reviewMock).toHaveBeenCalledWith("/tmp/k8s.termihub-plugin");
  });

  it("offers Settings… for a plugin that declares settings, opening its own settings", () => {
    expect(expectOneRowMenu(row("docker"))).toEqual([
      "Switch off",
      "Check for update",
      "Settings…",
      "---",
      "Uninstall…Delete",
    ]);
    rightClick(row("docker"));
    chooseMenuItem("plugin-menu-settings-docker");
    expect(openSettingsTab).toHaveBeenCalledWith({ category: "plugins", pluginId: "docker" });
  });

  it("draws a failed check with the shared failure glyph, not a red dot", () => {
    const mark = byTestId("plugin-update-failed-docker")!;
    expect(mark.getAttribute("aria-label")).toBe("Update check failed");
    expect(mark.querySelector('[data-icon="failure"]')).not.toBeNull();
    expect(mark.querySelector(".status-dot")).toBeNull();
    // The update mark keeps its amber dot: the two differ by more than colour.
    expect(byTestId("plugin-update-badge-k8s")!.querySelector('[data-icon="failure"]')).toBeNull();
  });

  it("says why the check failed under the row, with Retry and Show details", async () => {
    const line = byTestId("plugin-reason-docker")!;
    expect(line.classList.contains("service-row__reason")).toBe(true);
    expect(line.getAttribute("data-state")).toBe("error");
    expect(line.textContent).toContain("Couldn't check for updates: server returned 404");
    expect(byTestId("plugin-reason-k8s")).toBeNull();

    act(() => byTestId("plugin-reason-step-details-docker")!.click());
    expect(selectPlugin).toHaveBeenCalledWith("docker");

    checkUpdatesMock.mockResolvedValue([]);
    const retry = byTestId("plugin-reason-step-retryUpdateCheck-docker")!;
    expect(retry.textContent).toBe("Retry");
    await act(async () => retry.click());
    expect(checkUpdatesMock).toHaveBeenCalledWith("docker");
  });
});

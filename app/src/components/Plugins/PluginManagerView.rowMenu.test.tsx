/**
 * The Plugins list's one row menu and keys (#7967): right-click, "…" and
 * Shift+F10 open the same menu (Enable/Disable, Check for update, then
 * Uninstall… last); the arrow keys, Home and End move between rows; Enter
 * shows the plugin; Delete asks to uninstall it, as the detail panel does.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import React from "react";
import { useAppStore } from "@/store/appStore";
import type { InstalledPlugin, PluginState } from "@/types/plugin";
import { withTooltip } from "@/test/tooltip";
import { usePluginUpdateStore } from "@/plugins/pluginUpdateStore";
import {
  chooseMenuItem,
  expectOneRowMenu,
  pressOnRow,
  rightClick,
  keyDown,
} from "@/test/rowMenuContract";
import { PluginManagerView } from "./PluginManagerView";

const checkUpdatesMock = vi.fn();
const fetchIndexMock = vi.fn();

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@/services/api", () => ({
  previewPlugin: vi.fn(),
  assessPluginTrust: vi.fn(),
  checkPluginUpdates: (...a: unknown[]) => checkUpdatesMock(...a),
  fetchPluginIndex: (...a: unknown[]) => fetchIndexMock(...a),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

function plugin(id: string, name: string, state: PluginState): InstalledPlugin {
  return {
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
    },
    state,
    installedAt: 1,
  };
}

let container: HTMLDivElement;
let root: Root;
const selectPlugin = vi.fn();
const enablePlugin = vi.fn(async () => {});
const disablePlugin = vi.fn(async () => {});
const uninstallPlugin = vi.fn(async () => {});

const row = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="plugin-row-${id}"]`)!;

function render() {
  act(() => root.render(withTooltip(React.createElement(PluginManagerView))));
}

describe("Plugins list: one row menu and keys (#7967)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({
      plugins: [
        plugin("k8s", "Kubernetes Exec", "active"),
        plugin("logcol", "Log Colorizer", "disabled"),
        plugin("aws", "AWS CloudShell", "error"),
      ],
      selectPlugin,
      enablePlugin,
      disablePlugin,
      uninstallPlugin,
    });
    usePluginUpdateStore.setState({ entries: {}, indexOffers: {}, indexError: null });
    fetchIndexMock.mockResolvedValue({
      url: "https://idx",
      isDefault: true,
      signature: "verified",
      entries: [],
    });
    vi.clearAllMocks();
    render();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("lists the plugins as a tree of rows with one roving tab stop", () => {
    const tree = document.querySelector('[data-testid="plugin-rows"]')!;
    expect(tree.getAttribute("role")).toBe("tree");
    const rows = [...tree.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    expect(rows.map((r) => r.dataset.testid)).toEqual([
      "plugin-row-k8s",
      "plugin-row-logcol",
      "plugin-row-aws",
    ]);
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    // Delete is announced; F2 is not: a plugin's name is its manifest's.
    expect(rows[0].getAttribute("aria-keyshortcuts")).toBe("Shift+F10 Delete");
  });

  it("opens one menu by right-click, … and Shift+F10, Uninstall… last", () => {
    expect(expectOneRowMenu(row("k8s"))).toEqual([
      "Switch off",
      "Check for update",
      "---",
      "Uninstall…Delete",
    ]);
    expect(expectOneRowMenu(row("logcol"))[0]).toBe("Switch on");
    expect(expectOneRowMenu(row("aws"))[0]).toBe("Retry");
  });

  it("moves with the arrow keys, Home and End, and Enter shows the plugin", () => {
    pressOnRow(row("k8s"), "ArrowDown");
    expect(document.activeElement).toBe(row("logcol"));
    keyDown(row("logcol"), "End");
    expect(document.activeElement).toBe(row("aws"));
    keyDown(row("aws"), "Home");
    expect(document.activeElement).toBe(row("k8s"));
    keyDown(row("k8s"), "Enter");
    expect(selectPlugin).toHaveBeenCalledWith("k8s");
  });

  it("asks before Delete uninstalls the focused plugin", async () => {
    pressOnRow(row("logcol"), "Delete");
    expect(uninstallPlugin).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Uninstall Log Colorizer?");
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="plugin-uninstall-confirm"]')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(uninstallPlugin).toHaveBeenCalledWith("logcol");
  });

  it("enables, disables and checks from the menu", () => {
    rightClick(row("logcol"));
    chooseMenuItem("plugin-menu-enable-logcol");
    expect(enablePlugin).toHaveBeenCalledWith("logcol");
    // No open session: Disable needs no question.
    rightClick(row("k8s"));
    chooseMenuItem("plugin-menu-disable-k8s");
    expect(disablePlugin).toHaveBeenCalledWith("k8s");
    // The detail panel says how the check went.
    rightClick(row("aws"));
    chooseMenuItem("plugin-menu-check-update-aws");
    expect(selectPlugin).toHaveBeenCalledWith("aws");
    expect(fetchIndexMock).toHaveBeenCalled();
  });
});

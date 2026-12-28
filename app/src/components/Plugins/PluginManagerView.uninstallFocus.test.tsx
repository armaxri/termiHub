/**
 * Uninstalling a plugin keeps keyboard focus in the list (#9846), through the
 * shared delete-focus path every sidebar list uses (#9723): the next row,
 * else the previous one, else the empty state's first action.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import React from "react";
import { useAppStore } from "@/store/appStore";
import type { InstalledPlugin } from "@/types/plugin";
import { withTooltip } from "@/test/tooltip";
import { usePluginUpdateStore } from "@/plugins/pluginUpdateStore";
import { chooseMenuItem, pressOnRow, rightClick } from "@/test/rowMenuContract";
import { PluginManagerView } from "./PluginManagerView";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@/services/api", () => ({
  previewPlugin: vi.fn(),
  assessPluginTrust: vi.fn(),
  checkPluginUpdates: vi.fn(),
  fetchPluginIndex: vi.fn(),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

function plugin(id: string): InstalledPlugin {
  return {
    manifest: {
      id,
      name: id.toUpperCase(),
      version: "1.0.0",
      author: "author",
      description: "desc",
      license: "MIT",
      apiVersion: "1.0",
      platforms: ["macos"],
      permissions: [],
      extensions: {},
    },
    state: "active",
    installedAt: 1,
  };
}

let container: HTMLDivElement;
let root: Root;

const row = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="plugin-row-${id}"]`)!;

async function confirmUninstall() {
  await act(async () => {
    document
      .querySelector<HTMLElement>('[data-testid="plugin-uninstall-confirm"]')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
  });
}

describe("Plugins list: focus after an uninstall (#9846)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    const uninstallPlugin = vi.fn(async (id: string) => {
      useAppStore.setState((s) => ({ plugins: s.plugins.filter((p) => p.manifest.id !== id) }));
    });
    useAppStore.setState({ selectPlugin: vi.fn(), uninstallPlugin });
    usePluginUpdateStore.setState({ entries: {}, indexOffers: {}, indexError: null });
  });

  afterEach(() => {
    // Focus taken elsewhere ends any focus rescue still watching, so no timer
    // of it outlives the test (#9846).
    const elsewhere = document.createElement("button");
    document.body.appendChild(elsewhere);
    elsewhere.focus();
    elsewhere.remove();
    act(() => root.unmount());
    container.remove();
  });

  function render(ids: string[]) {
    useAppStore.setState({ plugins: ids.map(plugin) });
    act(() => root.render(withTooltip(React.createElement(PluginManagerView))));
  }

  it("moves to the next row after Delete uninstalls the middle plugin", async () => {
    render(["a", "b", "c"]);
    pressOnRow(row("b"), "Delete");
    await confirmUninstall();
    await vi.waitFor(() => expect(document.activeElement).toBe(row("c")));
    expect(row("b")).toBeNull();
  });

  it("moves to the previous row after the last plugin goes, from the row menu", async () => {
    render(["a", "b", "c"]);
    rightClick(row("c"));
    chooseMenuItem("plugin-menu-uninstall-c");
    await confirmUninstall();
    await vi.waitFor(() => expect(document.activeElement).toBe(row("b")));
  });

  it("lands on the empty state's first action when the only plugin goes", async () => {
    render(["a"]);
    pressOnRow(row("a"), "Delete");
    await confirmUninstall();
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        document.querySelector('[data-testid="plugin-list-empty"] [data-testid="plugin-browse"]')
      )
    );
  });
});

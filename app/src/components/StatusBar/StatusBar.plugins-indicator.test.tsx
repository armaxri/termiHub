/**
 * The status-bar plugin item (#1997, #5931): it reads "1 plugin" / "3 plugins"
 * in words, not the cryptic "N · M"; the tooltip and accessible name add the
 * enabled count and say a click opens the Plugins sidebar.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import type { InstalledPlugin, PluginState } from "@/types/plugin";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { statusBarCountForms } from "@/test/statusBarCount";
import { flushAsync } from "@/test/flushAsync";
import { usePluginUpdateStore } from "@/plugins/pluginUpdateStore";
import type { PluginIndexEntryView } from "@/types/plugin";
import { StatusBar } from "./StatusBar";

setupSettingsRegion();

function plugin(id: string, state: PluginState): InstalledPlugin {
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
    state,
    installedAt: 0,
  };
}

describe("StatusBar — plugins indicator (#5931)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let setSidebarView: ReturnType<typeof vi.fn<(view: string) => void>>;
  const selectPlugin = vi.fn<(id: string) => void>();

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    setSidebarView = vi.fn<(view: string) => void>();
    selectPlugin.mockClear();
    useAppStore.setState({ setSidebarView, selectPlugin });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
    usePluginUpdateStore.setState({ entries: {}, indexOffers: {} });
  });

  const indicator = () => container.querySelector<HTMLElement>('[data-testid="plugins-indicator"]');

  async function renderWith(plugins: InstalledPlugin[]) {
    useAppStore.setState({ plugins });
    act(() =>
      root.render(React.createElement(TooltipProvider, null, React.createElement(StatusBar)))
    );
    await flushAsync();
  }

  it("renders nothing with no plugins installed", async () => {
    await renderWith([]);
    expect(indicator()).toBeNull();
  });

  it("reads '1 plugin' for one installed plugin", async () => {
    await renderWith([plugin("a", "active")]);
    expect(indicator()!.textContent).toBe("1 plugin");
    // The standard icon-text gap, not the icon touching the text (#6342).
    expect(indicator()!.classList.contains("status-bar__item--with-icon")).toBe(true);
    expect(indicator()!.getAttribute("aria-label")).toBe(
      "1 plugin installed, 1 on — click to open the plugin list"
    );
  });

  it("reads '3 plugins' with the enabled count in the label, and opens Plugins", async () => {
    await renderWith([plugin("a", "active"), plugin("b", "disabled"), plugin("c", "active")]);
    const item = indicator()!;
    expect(item.textContent).toBe("3 plugins");
    expect(item.textContent).not.toContain("·");
    expect(statusBarCountForms(item)).toEqual({ full: "3 plugins", short: "3" });
    expect(item.getAttribute("aria-label")).toBe(
      "3 plugins installed, 2 on — click to open the plugin list"
    );
    act(() => item.click());
    expect(setSidebarView).toHaveBeenCalledWith("plugins");
    expect(selectPlugin).not.toHaveBeenCalled();
  });

  // #9843: a failed plugin is said with the red dot, and a click shows it.
  it("says a failed plugin with the red dot, and a click shows that plugin", async () => {
    await renderWith([plugin("a", "active"), plugin("b", "disabled"), plugin("c", "error")]);
    const item = indicator()!;
    // Shrunk, it shows the 1 failed plugin, not the 3 installed (#9915).
    expect(statusBarCountForms(item)).toEqual({ full: "3 plugins · 1 failed", short: "1" });
    expect(item.getAttribute("aria-label")).toBe(
      "3 plugins · 1 failed, 1 on — click to show the first that needs a look"
    );
    expect(item.getAttribute("data-status-warning")).toBe("true");
    const dot = container.querySelector('[data-testid="plugins-indicator-dot"]')!;
    expect(dot.classList.contains("attention-mark--error")).toBe(true);
    act(() => item.click());
    expect(setSidebarView).toHaveBeenCalledWith("plugins");
    expect(selectPlugin).toHaveBeenCalledWith("c");
  });

  it("shrinks to every plugin when all of them failed (#9915)", async () => {
    await renderWith([plugin("a", "error"), plugin("b", "error")]);
    expect(statusBarCountForms(indicator()!)).toEqual({ full: "2 plugins · 2 failed", short: "2" });
  });

  // #9606: the click toggled the view, so Plugins already showing collapsed.
  it("leaves the Plugins sidebar open when it already shows", async () => {
    useAppStore.setState({ sidebarView: "plugins", sidebarCollapsed: false });
    await renderWith([plugin("a", "active")]);
    act(() => indicator()!.click());
    expect(setSidebarView).not.toHaveBeenCalled();
  });

  it("says a waiting update on the chip, with the amber dot (#6901)", async () => {
    await renderWith([plugin("a", "active"), plugin("b", "active"), plugin("c", "disabled")]);
    const dot = () => container.querySelector('[data-testid="plugins-indicator-dot"]');
    expect(dot()).toBeNull();

    act(() =>
      usePluginUpdateStore.setState({
        indexOffers: {
          b: { entry: { id: "b", version: "2.0.0" }, installedVersion: "1.0.0" } as never,
        } as Record<string, PluginIndexEntryView>,
      })
    );
    const item = indicator()!;
    expect(statusBarCountForms(item)).toEqual({ full: "3 plugins · 1 update", short: "1" });
    // The accessible name starts with the visible text (label in name).
    expect(item.getAttribute("aria-label")).toBe(
      "3 plugins · 1 update available, 2 on — click to show the first that needs a look"
    );
    expect(dot()!.classList.contains("attention-mark--notice")).toBe(true);
    // The click shows the plugin with the update (#9843).
    act(() => item.click());
    expect(selectPlugin).toHaveBeenCalledWith("b");
  });
});

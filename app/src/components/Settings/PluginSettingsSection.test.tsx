/**
 * Tests for the Plugins settings section (#2000): one group per plugin that
 * declares settings, rendered from its manifest schema; values load via
 * get_plugin_settings and a save round-trips through update_plugin_settings;
 * plugins with no declared settings are omitted.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import React from "react";
import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";
import type { InstalledPlugin, PluginManifest, PluginSettingSchema } from "@/types/plugin";
import { REDUCE_MOTION_ATTRIBUTE } from "@/utils/reduceMotion";
import { PluginSettingsSection } from "./PluginSettingsSection";

function manifest(
  id: string,
  settings: Record<string, PluginSettingSchema> | undefined,
  overrides: Partial<PluginManifest> = {}
): PluginManifest {
  return {
    id,
    name: `Plugin ${id}`,
    version: "1.0.0",
    author: "acme",
    description: `The ${id} plugin.`,
    license: "MIT",
    apiVersion: "1.0",
    platforms: ["macos"],
    permissions: ["settings"],
    extensions: { protocolParser: { name: id, description: "", entryPoint: "index.js" } },
    settings,
    ...overrides,
  };
}

function plugin(
  id: string,
  settings: Record<string, PluginSettingSchema> | undefined
): InstalledPlugin {
  return { manifest: manifest(id, settings), state: "active", installedAt: 1767225600000 };
}

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

async function render(focusPluginId?: string | null) {
  await act(async () => {
    root.render(React.createElement(PluginSettingsSection, { focusPluginId }));
  });
  // Flush the async get_plugin_settings load chain (catch → then → setState).
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const setNativeValue = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("PluginSettingsSection (#2000)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.useRealTimers();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("renders one group per plugin that declares settings, with a badge", async () => {
    const getPluginSettings = vi.fn(() => Promise.resolve({}));
    useAppStore.setState({
      plugins: [
        plugin("log-colorizer", {
          namespace: { type: "string", default: "default", description: "Target namespace" },
        }),
      ],
      getPluginSettings,
    });
    await render();

    const group = query("plugin-settings-log-colorizer");
    expect(group).not.toBeNull();
    expect(group?.textContent).toContain("Plugin log-colorizer");
    expect(group?.textContent).toContain("plugin");
    // The declared field renders through DynamicForm.
    expect(query("field-namespace")).not.toBeNull();
    expect(getPluginSettings).toHaveBeenCalledWith("log-colorizer");
  });

  // #9026: a deep-linked plugin jumps into view with Reduce motion on.
  it.each([
    ["on", "auto"],
    ["off", "smooth"],
  ] as const)(
    "scrolls a deep-linked plugin with Reduce motion %s using behavior %s",
    async (choice, behavior) => {
      useAppStore.setState({
        plugins: [
          plugin("log-colorizer", {
            namespace: { type: "string", default: "x", description: "Target namespace" },
          }),
        ],
        getPluginSettings: vi.fn(() => Promise.resolve({})),
      });
      const calls: { el: Element; opts: unknown }[] = [];
      const original = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (this: Element, opts?: unknown) {
        calls.push({ el: this, opts });
      };
      document.documentElement.setAttribute(REDUCE_MOTION_ATTRIBUTE, choice);
      try {
        await render("log-colorizer");
        const group = query("plugin-settings-log-colorizer");
        expect(group).not.toBeNull();
        const groupCalls = calls.filter((c) => c.el === group);
        expect(groupCalls.length).toBeGreaterThan(0);
        for (const c of groupCalls) expect(c.opts).toEqual({ block: "start", behavior });
      } finally {
        Element.prototype.scrollIntoView = original;
        document.documentElement.removeAttribute(REDUCE_MOTION_ATTRIBUTE);
      }
    }
  );

  it("seeds the form with stored values layered over defaults", async () => {
    useAppStore.setState({
      plugins: [
        plugin("k8s", {
          namespace: { type: "string", default: "default", description: "" },
        }),
      ],
      getPluginSettings: vi.fn(() => Promise.resolve({ namespace: "kube-system" })),
    });
    await render();

    const input = query("field-namespace") as HTMLInputElement;
    expect(input.value).toBe("kube-system");
  });

  it("persists an edit through update_plugin_settings (save round-trip)", async () => {
    const updatePluginSettings = vi.fn(() => Promise.resolve());
    useAppStore.setState({
      plugins: [
        plugin("k8s", {
          namespace: { type: "string", default: "default", description: "" },
        }),
      ],
      getPluginSettings: vi.fn(() => Promise.resolve({ namespace: "default" })),
      updatePluginSettings,
    });
    await render();

    const input = query("field-namespace") as HTMLInputElement;
    act(() => setNativeValue(input, "prod"));

    // Wait out the 300ms save debounce, then flush the update promise.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350));
    });

    expect(updatePluginSettings).toHaveBeenCalledWith(
      "k8s",
      expect.objectContaining({ namespace: "prod" })
    );
    // Inline saved acknowledgment surfaces.
    expect(query("plugin-settings-saved-k8s")?.textContent).toContain("Saved");
  });

  it("omits plugins that declare no settings", async () => {
    useAppStore.setState({
      plugins: [
        plugin("has-none", undefined),
        plugin("has-empty", {}),
        plugin("has-one", { flag: { type: "boolean", default: false, description: "" } }),
      ],
      getPluginSettings: vi.fn(() => Promise.resolve({})),
    });
    await render();

    expect(query("plugin-settings-has-none")).toBeNull();
    expect(query("plugin-settings-has-empty")).toBeNull();
    expect(query("plugin-settings-has-one")).not.toBeNull();
  });

  it("says installed plugins have no settings when none declares any (#6476)", async () => {
    useAppStore.setState({ plugins: [plugin("plain", undefined)] });
    await render();
    const empty = query("plugin-settings-empty");
    expect(empty?.textContent).toContain("Installed plugins have no settings.");
    expect(empty?.textContent).not.toContain("No plugins installed");
    // The Plugins view's words (#8176, #9850).
    expect(empty?.textContent).toContain(
      "Switch them on or off, or uninstall them, in the Plugins view."
    );
  });

  it("says nothing is installed, not that settings are missing (#6476)", async () => {
    useAppStore.setState({ plugins: [] });
    await render();
    const empty = query("plugin-settings-empty");
    expect(empty?.textContent).toContain("No plugins installed yet.");
    expect(empty?.textContent).not.toContain("settings");
  });

  it("points the empty state at every install route on this page (#6678)", async () => {
    useAppStore.setState({ plugins: [] });
    await render();
    const empty = query("plugin-settings-empty");
    // The text names the "Add a plugin" buttons right below it (#8452).
    expect(empty?.textContent).toContain("Add one with Browse, From file or From URL below.");
    expect(empty?.textContent).not.toContain("in the Plugins view");
  });

  it("offers no sidebar button when nothing is installed (#8452)", async () => {
    useAppStore.setState({ plugins: [] });
    await render();
    // The next step is the "Add a plugin" section below, not the sidebar.
    expect(query("plugin-settings-open-view")).toBeNull();
  });

  describe("Show plugins in the sidebar (#6476, #6678)", () => {
    const PLAIN = () => [plugin("plain", undefined)];

    it("says where the button goes", async () => {
      useAppStore.setState({ plugins: PLAIN() });
      await render();
      expect(query("plugin-settings-open-view")?.textContent).toBe("Show plugins in the sidebar");
    });

    function clickOpenView() {
      act(() => {
        query("plugin-settings-open-view")!.dispatchEvent(
          new MouseEvent("click", { bubbles: true })
        );
      });
    }

    it("shows the Plugins sidebar view from the empty state", async () => {
      useAppStore.setState({
        plugins: PLAIN(),
        sidebarView: "connections",
        sidebarCollapsed: false,
      });
      await render();
      clickOpenView();
      expect(useAppStore.getState().sidebarView).toBe("plugins");
      expect(useAppStore.getState().sidebarCollapsed).toBe(false);
    });

    it("leaves an open Plugins view open", async () => {
      useAppStore.setState({ plugins: PLAIN(), sidebarView: "plugins", sidebarCollapsed: false });
      await render();
      clickOpenView();
      expect(useAppStore.getState().sidebarView).toBe("plugins");
      expect(useAppStore.getState().sidebarCollapsed).toBe(false);
    });

    it("is offered beside configurable plugins too", async () => {
      useAppStore.setState({
        plugins: [plugin("alpha", { ns: { type: "string", default: "a", description: "" } })],
        getPluginSettings: () => Promise.resolve({}),
      });
      await render();
      expect(query("plugin-settings-open-view")).not.toBeNull();
    });
  });

  describe("per-plugin debounced saves (#3022)", () => {
    function twoPlugins(
      updatePluginSettings: (id: string, settings: Record<string, unknown>) => Promise<void>
    ) {
      useAppStore.setState({
        plugins: [
          plugin("alpha", { namespace: { type: "string", default: "a", description: "" } }),
          plugin("beta", { region: { type: "string", default: "b", description: "" } }),
        ],
        getPluginSettings: vi.fn(() => Promise.resolve({})),
        updatePluginSettings,
      });
    }

    it("coalesces saves per plugin independently", async () => {
      const updatePluginSettings = vi.fn(() => Promise.resolve());
      twoPlugins(updatePluginSettings);
      await render();
      vi.useFakeTimers();

      const ns = query("field-namespace") as HTMLInputElement;
      const region = query("field-region") as HTMLInputElement;

      act(() => setNativeValue(ns, "one"));
      act(() => {
        vi.advanceTimersByTime(200);
      });
      // Editing beta must neither delay nor drop alpha's pending save.
      act(() => setNativeValue(region, "eu"));
      act(() => setNativeValue(ns, "two"));
      act(() => {
        vi.advanceTimersByTime(299);
      });
      expect(updatePluginSettings).not.toHaveBeenCalled();

      // The save fires here; await its promise inside act() so the ack settles.
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
      expect(updatePluginSettings).toHaveBeenCalledTimes(2);
      expect(updatePluginSettings).toHaveBeenCalledWith(
        "alpha",
        expect.objectContaining({ namespace: "two" })
      );
      expect(updatePluginSettings).toHaveBeenCalledWith(
        "beta",
        expect.objectContaining({ region: "eu" })
      );
    });

    it("re-arming one plugin's save does not delay another's", async () => {
      const updatePluginSettings = vi.fn(() => Promise.resolve());
      twoPlugins(updatePluginSettings);
      await render();
      vi.useFakeTimers();

      act(() => setNativeValue(query("field-namespace") as HTMLInputElement, "x"));
      act(() => {
        vi.advanceTimersByTime(200);
      });
      act(() => setNativeValue(query("field-region") as HTMLInputElement, "us"));
      // The save fires here; await its promise inside act() so the ack settles.
      await act(async () => {
        vi.advanceTimersByTime(100);
      });
      expect(updatePluginSettings).toHaveBeenCalledTimes(1);
      expect(updatePluginSettings).toHaveBeenLastCalledWith(
        "alpha",
        expect.objectContaining({ namespace: "x" })
      );
    });

    // #9951: an edit made just before leaving Settings is saved, not dropped.
    it("flushes pending saves on unmount (#9951)", async () => {
      const updatePluginSettings = vi.fn(() => Promise.resolve());
      twoPlugins(updatePluginSettings);
      await render();
      vi.useFakeTimers();

      act(() => setNativeValue(query("field-namespace") as HTMLInputElement, "x"));
      act(() => setNativeValue(query("field-region") as HTMLInputElement, "y"));
      act(() => root.unmount());
      expect(vi.getTimerCount()).toBe(0);
      expect(updatePluginSettings).toHaveBeenCalledTimes(2);
      expect(updatePluginSettings).toHaveBeenCalledWith(
        "alpha",
        expect.objectContaining({ namespace: "x" })
      );
      expect(updatePluginSettings).toHaveBeenCalledWith(
        "beta",
        expect.objectContaining({ region: "y" })
      );

      root = createRoot(container);
      vi.useRealTimers();
    });

    // #9951: a flushed save that fails after the card is gone still says so,
    // in a toast, since nothing on screen can.
    it("toasts a flushed save that fails after unmount (#9951)", async () => {
      const failure = vi.spyOn(toast, "failure").mockImplementation(() => "id");
      const updatePluginSettings = vi.fn(() => Promise.reject(new Error("disk full")));
      twoPlugins(updatePluginSettings);
      await render();

      act(() => setNativeValue(query("field-namespace") as HTMLInputElement, "x"));
      act(() => root.unmount());
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(updatePluginSettings).toHaveBeenCalledTimes(1);
      expect(failure).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Couldn't save “Plugin alpha” settings", quiet: false })
      );

      root = createRoot(container);
    });
  });

  // #9951: a failed read never shows defaults as if they were saved.
  describe("failed read (#9951)", () => {
    it("shows the failure with Retry in place of the form, so nothing can be saved", async () => {
      const getPluginSettings = vi.fn(() => Promise.reject(new Error("settings file locked")));
      const updatePluginSettings = vi.fn(() => Promise.resolve());
      useAppStore.setState({
        plugins: [
          plugin("k8s", { namespace: { type: "string", default: "default", description: "" } }),
        ],
        getPluginSettings,
        updatePluginSettings,
      });
      await render();

      const error = query("plugin-settings-read-error-k8s");
      expect(error).not.toBeNull();
      expect(error?.getAttribute("role")).toBe("alert");
      expect(error?.textContent).toContain("Couldn't read the saved settings");
      expect(error?.textContent).toContain("Settings file locked");
      // No form: the schema defaults are never shown as the saved values.
      expect(query("field-namespace")).toBeNull();
      expect(query("plugin-settings-loading-k8s")).toBeNull();
      expect(updatePluginSettings).not.toHaveBeenCalled();
    });

    it("loads the stored values on Retry", async () => {
      const getPluginSettings = vi
        .fn<() => Promise<Record<string, string>>>()
        .mockRejectedValueOnce(new Error("locked"))
        .mockResolvedValueOnce({ namespace: "kube-system" });
      useAppStore.setState({
        plugins: [
          plugin("k8s", { namespace: { type: "string", default: "default", description: "" } }),
        ],
        getPluginSettings,
      });
      await render();
      expect(query("field-namespace")).toBeNull();

      await act(async () => {
        query("plugin-settings-read-retry-k8s")!.dispatchEvent(
          new MouseEvent("click", { bubbles: true })
        );
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(getPluginSettings).toHaveBeenCalledTimes(2);
      expect(query("plugin-settings-read-error-k8s")).toBeNull();
      expect((query("field-namespace") as HTMLInputElement).value).toBe("kube-system");
    });
  });

  // #9951: a failed save is told on the card, not only in a toast.
  describe("failed save (#9951)", () => {
    function k8s(updatePluginSettings: () => Promise<void>) {
      useAppStore.setState({
        plugins: [
          plugin("k8s", { namespace: { type: "string", default: "default", description: "" } }),
        ],
        getPluginSettings: vi.fn(() => Promise.resolve({ namespace: "default" })),
        updatePluginSettings,
      });
    }

    async function editAndWait(value: string) {
      act(() => setNativeValue(query("field-namespace") as HTMLInputElement, value));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 350));
      });
    }

    it("shows the failure on the card with its reason and a Not saved mark", async () => {
      const failure = vi.spyOn(toast, "failure").mockImplementation(() => "id");
      k8s(vi.fn(() => Promise.reject(new Error("disk full"))));
      await render();
      await editAndWait("prod");

      const error = query("plugin-settings-save-error-k8s");
      expect(error).not.toBeNull();
      expect(error?.getAttribute("role")).toBe("alert");
      expect(error?.textContent).toContain("Couldn't save the last change.");
      expect(error?.textContent).toContain("Disk full");
      expect(
        query("plugin-settings-k8s")?.querySelector('[data-testid="settings-not-saved-mark"]')
      ).not.toBeNull();
      expect(query("plugin-settings-saved-k8s")?.textContent).not.toContain("Saved");
      // Shown in place, so the record is kept quietly rather than as a toast.
      expect(failure).toHaveBeenCalledWith(expect.objectContaining({ quiet: true }));
    });

    it("saves the latest values again on Retry and clears the failure", async () => {
      vi.spyOn(toast, "failure").mockImplementation(() => "id");
      const updatePluginSettings = vi
        .fn<() => Promise<void>>()
        .mockRejectedValueOnce(new Error("disk full"))
        .mockResolvedValueOnce(undefined);
      k8s(updatePluginSettings);
      await render();
      await editAndWait("prod");
      expect(query("plugin-settings-save-error-k8s")).not.toBeNull();

      await act(async () => {
        query("plugin-settings-save-retry-k8s")!.dispatchEvent(
          new MouseEvent("click", { bubbles: true })
        );
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(updatePluginSettings).toHaveBeenCalledTimes(2);
      expect(updatePluginSettings).toHaveBeenLastCalledWith(
        "k8s",
        expect.objectContaining({ namespace: "prod" })
      );
      expect(query("plugin-settings-save-error-k8s")).toBeNull();
      expect(query("plugin-settings-saved-k8s")?.textContent).toContain("Saved");
    });
  });
});

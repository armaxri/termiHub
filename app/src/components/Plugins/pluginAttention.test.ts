/**
 * Which plugins need a look (#9843), and the first one the status-bar chip
 * shows: failed or crashed first, then blocked, then one with an update.
 */
import { describe, it, expect } from "vitest";
import type { InstalledPlugin, PluginState } from "@/types/plugin";
import { pluginAttention, pluginLook, pluginsBadge } from "./pluginAttention";

function plugin(
  id: string,
  state: PluginState,
  over: Partial<InstalledPlugin> = {},
  extensions: InstalledPlugin["manifest"]["extensions"] = {}
): InstalledPlugin {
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
      extensions,
    },
    state,
    installedAt: 0,
    ...over,
  };
}

const native = { terminalBackend: { connectionType: "x", displayName: "X", configSchema: {} } };
const blockedNative = (id: string) =>
  plugin(id, "error", { errorMessage: "native plugins are disabled" }, native);
const parser = { protocolParser: { name: "p", entryPoint: "index.js" } } as never;

describe("pluginLook (#9843)", () => {
  it("says failed for an error, crashed for a host switch-off after crashes", () => {
    expect(pluginLook(plugin("a", "error"), true, undefined)).toBe("failed");
    expect(pluginLook(plugin("a", "incompatible"), true, undefined)).toBe("failed");
    expect(pluginLook(plugin("a", "disabled"), true, "Disabled after 3 crashes")).toBe("crashed");
  });

  it("says blocked for a plugin a switch or trust step holds back", () => {
    expect(pluginLook(blockedNative("a"), true, undefined)).toBe("blocked");
    expect(pluginLook(plugin("a", "active", {}, parser), false, undefined)).toBe("blocked");
  });

  it("is null for a plugin that is on, or that the user switched off", () => {
    expect(pluginLook(plugin("a", "active"), true, undefined)).toBeNull();
    expect(pluginLook(plugin("a", "disabled"), true, undefined)).toBeNull();
  });
});

describe("pluginAttention (#9843)", () => {
  const none = {
    frontendPluginsEnabled: true,
    offReasonOf: () => undefined,
    hasUpdate: () => false,
  };

  it("counts each kind and has nothing to look at when all is well", () => {
    expect(pluginAttention([plugin("a", "active")], none)).toEqual({
      failed: 0,
      crashed: 0,
      blocked: 0,
      updates: 0,
      lookAt: null,
    });
  });

  it("looks at a failed or crashed plugin first, in list order", () => {
    const plugins = [
      plugin("upd", "active"),
      blockedNative("blk"),
      plugin("crash", "disabled"),
      plugin("fail", "error"),
    ];
    const result = pluginAttention(plugins, {
      frontendPluginsEnabled: true,
      offReasonOf: (p) => (p.manifest.id === "crash" ? "Disabled after 3 crashes" : undefined),
      hasUpdate: (p) => p.manifest.id === "upd",
    });
    expect(result).toEqual({ failed: 1, crashed: 1, blocked: 1, updates: 1, lookAt: "crash" });
  });

  it("then a blocked plugin, then one with an update", () => {
    const hasUpdate = (p: InstalledPlugin) => p.manifest.id === "upd";
    expect(
      pluginAttention([plugin("upd", "active"), blockedNative("blk")], { ...none, hasUpdate })
        .lookAt
    ).toBe("blk");
    expect(
      pluginAttention([plugin("ok", "active"), plugin("upd", "active")], { ...none, hasUpdate })
        .lookAt
    ).toBe("upd");
  });
});

describe("pluginsBadge (#9853)", () => {
  const counts = { failed: 0, crashed: 0, blocked: 0, updates: 0, lookAt: null };

  it("is null when no plugin needs a look", () => {
    expect(pluginsBadge(counts)).toBeNull();
  });

  it("counts a failed plugin in red, worded like the chip", () => {
    expect(pluginsBadge({ ...counts, failed: 1 })).toEqual({
      count: 1,
      tone: "error",
      label: "1 failed",
    });
  });

  it("counts a crashed plugin in red", () => {
    expect(pluginsBadge({ ...counts, crashed: 2 })).toEqual({
      count: 2,
      tone: "error",
      label: "2 crashed",
    });
  });

  it("counts a blocked plugin in amber", () => {
    expect(pluginsBadge({ ...counts, blocked: 1 })).toEqual({
      count: 1,
      tone: "notice",
      label: "1 blocked",
    });
  });

  it("counts an update in amber", () => {
    expect(pluginsBadge({ ...counts, updates: 2 })).toEqual({
      count: 2,
      tone: "notice",
      label: "2 updates available",
    });
  });

  it("adds every kind up, red while one failed, in the chip's order", () => {
    expect(pluginsBadge({ failed: 1, crashed: 1, blocked: 2, updates: 1, lookAt: "a" })).toEqual({
      count: 5,
      tone: "error",
      label: "1 failed, 1 crashed, 2 blocked, 1 update available",
    });
  });
});

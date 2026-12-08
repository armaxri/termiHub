/**
 * Tests for the plugin session-impact helpers (#6924): counting the open
 * sessions and saved connections a terminal-backend plugin serves, and the
 * confirmation texts built from them.
 */
import { describe, it, expect } from "vitest";
import type { InstalledPlugin } from "@/types/plugin";
import type { PanelNode } from "@/types/terminal";
import type { SavedConnection } from "@/types/connection";
import { pluginConnectionTypeId } from "@/utils/pluginConnectionTypes";
import { resetSettingsMessage } from "@/utils/pluginResetSettings";
import {
  countPluginSavedConnections,
  countPluginSessions,
  openSessionsText,
  uninstallMessage,
} from "./pluginSessionImpact";

function plugin(withBackend = true): InstalledPlugin {
  return {
    manifest: {
      id: "k8s",
      name: "Kubernetes Exec",
      version: "1.0.0",
      author: "a",
      description: "",
      license: "MIT",
      apiVersion: "1.0",
      platforms: [],
      permissions: [],
      extensions: withBackend
        ? {
            terminalBackend: {
              connectionType: "k8s-exec",
              displayName: "Kubernetes Exec",
              configSchema: {},
            },
          }
        : {},
    },
    state: "active",
    installedAt: 1,
  };
}

const backendType = pluginConnectionTypeId("k8s", "k8s-exec");

function tab(type: string, contentType = "terminal") {
  return { id: `${type}-${Math.random()}`, contentType, config: { type, config: {} } };
}

function tree(types: string[][]): PanelNode {
  return {
    type: "split",
    id: "root",
    direction: "horizontal",
    children: types.map((tabs, i) => ({
      type: "leaf",
      id: `leaf-${i}`,
      tabs: tabs.map((t) => tab(t)),
      activeTabId: null,
    })),
  } as unknown as PanelNode;
}

function saved(type: string): SavedConnection {
  return { id: type, name: type, config: { type, config: {} } } as unknown as SavedConnection;
}

describe("plugin session impact (#6924)", () => {
  it("counts the plugin's terminal tabs across every leaf", () => {
    const root = tree([[backendType, "local"], [backendType], ["ssh"]]);
    expect(countPluginSessions(plugin(), root)).toBe(2);
  });

  it("counts nothing for a plugin without a terminal backend", () => {
    const root = tree([[backendType]]);
    expect(countPluginSessions(plugin(false), root)).toBe(0);
    expect(countPluginSavedConnections(plugin(false), [saved(backendType)])).toBe(0);
    expect(countPluginSessions(undefined, root)).toBe(0);
  });

  it("counts saved connections of the plugin's namespaced type only", () => {
    const list = [saved(backendType), saved(backendType), saved("k8s-exec"), saved("ssh")];
    expect(countPluginSavedConnections(plugin(), list)).toBe(2);
  });

  it("words the session count", () => {
    expect(openSessionsText(1)).toBe("1 open session");
    expect(openSessionsText(3)).toBe("3 open sessions");
  });

  it("builds the uninstall message from sessions and saved connections", () => {
    expect(uninstallMessage(0, 0)).toBe("This removes the plugin and its configuration.");
    expect(uninstallMessage(2, 1)).toBe(
      "This ends its 2 open sessions. 1 saved connection uses it and will stop working until " +
        "it is reinstalled. This removes the plugin and its configuration."
    );
    expect(uninstallMessage(0, 4)).toContain("4 saved connections use it");
  });

  it("names the settings an update reset", () => {
    expect(resetSettingsMessage("K8s", undefined)).toBeUndefined();
    expect(resetSettingsMessage("K8s", [])).toBeUndefined();
    expect(resetSettingsMessage("K8s", ["namespace"])).toBe(
      "K8s was updated. This setting no longer fits the new version and was reset to its " +
        "default: namespace."
    );
    expect(resetSettingsMessage("K8s", ["a", "b"])).toContain("reset to their defaults: a, b.");
  });
});

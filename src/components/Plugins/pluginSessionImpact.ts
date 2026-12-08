/**
 * What a plugin action does to the user's work (#6924): how many open terminal
 * sessions a terminal-backend plugin serves (Disable, Update and Uninstall end
 * them) and how many saved connections use its connection type (Uninstall
 * leaves them as "plugin missing" rows).
 */
import { useMemo } from "react";
import { useLayoutRenderTree } from "@/store/layoutSelectors";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { getAllLeaves } from "@/utils/panelTree";
import { pluginConnectionTypeId } from "@/utils/pluginConnectionTypes";
import type { InstalledPlugin } from "@/types/plugin";
import type { PanelNode } from "@/types/terminal";
import type { SavedConnection } from "@/types/connection";

/**
 * The namespaced connection-type id a terminal-backend plugin registers, or
 * `undefined` for a plugin without a terminal backend. Sessions and saved
 * connections carry this id, not the bare manifest `connectionType` (PLG-007).
 */
export function pluginBackendTypeId(plugin: InstalledPlugin | undefined): string | undefined {
  const declared = plugin?.manifest.extensions.terminalBackend?.connectionType;
  if (!plugin || !declared) return undefined;
  return pluginConnectionTypeId(plugin.manifest.id, declared);
}

/** Count the open terminal tabs in `rootPanel` served by `plugin`'s backend. */
export function countPluginSessions(
  plugin: InstalledPlugin | undefined,
  rootPanel: PanelNode
): number {
  const backendType = pluginBackendTypeId(plugin);
  if (!backendType) return 0;
  let count = 0;
  for (const leaf of getAllLeaves(rootPanel)) {
    for (const tab of leaf.tabs) {
      if (tab.contentType === "terminal" && tab.config.type === backendType) count += 1;
    }
  }
  return count;
}

/** Count the saved connections that use `plugin`'s connection type. */
export function countPluginSavedConnections(
  plugin: InstalledPlugin | undefined,
  connections: readonly SavedConnection[]
): number {
  const backendType = pluginBackendTypeId(plugin);
  if (!backendType) return 0;
  return connections.filter((c) => c.config.type === backendType).length;
}

/** Open terminal sessions served by `plugin` — 0 for a non-backend plugin. */
export function usePluginOpenSessions(plugin: InstalledPlugin | undefined): number {
  const rootPanel = useLayoutRenderTree();
  return useMemo(() => countPluginSessions(plugin, rootPanel), [plugin, rootPanel]);
}

/** Saved connections of `plugin`'s connection type — 0 for a non-backend plugin. */
export function usePluginSavedConnections(plugin: InstalledPlugin | undefined): number {
  const { connections } = useProjectedConnections();
  return useMemo(() => countPluginSavedConnections(plugin, connections), [plugin, connections]);
}

/** "1 open session" / "3 open sessions". */
export function openSessionsText(count: number): string {
  return `${count} open session${count === 1 ? "" : "s"}`;
}

/**
 * The Uninstall confirmation text (#6924): the open sessions it ends, the saved
 * connections that stop working, then what it removes.
 */
export function uninstallMessage(sessions: number, savedConnections: number): string {
  const parts: string[] = [];
  if (sessions > 0) parts.push(`This ends its ${openSessionsText(sessions)}.`);
  if (savedConnections > 0) {
    parts.push(
      savedConnections === 1
        ? "1 saved connection uses it and will stop working until it is reinstalled."
        : `${savedConnections} saved connections use it and will stop working until it is reinstalled.`
    );
  }
  parts.push("This removes the plugin and its configuration.");
  return parts.join(" ");
}

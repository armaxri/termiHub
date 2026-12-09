/**
 * How many installed plugins have an update waiting (#6901), from either
 * source the plugin update check records (PROD-051): the plugin's own
 * `updateUrl` or the plugin index. The activity bar's Plugins badge, the
 * status-bar plugins chip and the palette's "Review plugin updates" read it.
 */
import { useAppStore } from "@/store/appStore";
import type { InstalledPlugin, PluginIndexEntryView } from "@/types/plugin";
import {
  hasAvailableUpdate,
  usePluginUpdateStore,
  type PluginUpdateEntry,
} from "./pluginUpdateStore";

/** The number of `plugins` with an update from either source. */
export function pluginUpdateCount(
  plugins: readonly InstalledPlugin[],
  entries: Record<string, PluginUpdateEntry>,
  offers: Record<string, PluginIndexEntryView>
): number {
  return plugins.filter((plugin) => hasAvailableUpdate(entries, plugin, offers)).length;
}

/** The current count, outside React (the palette builds its list on open). */
export function currentPluginUpdateCount(): number {
  const { entries, indexOffers } = usePluginUpdateStore.getState();
  return pluginUpdateCount(useAppStore.getState().plugins, entries, indexOffers);
}

/** The live count of installed plugins with an update waiting. */
export function usePluginUpdateCount(): number {
  const plugins = useAppStore((s) => s.plugins);
  const entries = usePluginUpdateStore((s) => s.entries);
  const offers = usePluginUpdateStore((s) => s.indexOffers);
  return pluginUpdateCount(plugins, entries, offers);
}

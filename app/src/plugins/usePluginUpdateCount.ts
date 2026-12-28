/**
 * How many installed plugins have an update waiting (#6901), from either
 * source the plugin update check records: the plugin's own
 * `updateUrl` or the plugin index. The Settings nav and the palette's
 * "Review plugin updates" read it; the activity-bar badge and the status-bar
 * chip count updates through `usePluginAttention` (#9843, #9853).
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

/**
 * The first installed plugin with an update waiting, in list order, outside
 * React: the one "Review plugin updates" shows (#9843). `null` when none.
 */
export function currentFirstPluginUpdate(): string | null {
  const { entries, indexOffers } = usePluginUpdateStore.getState();
  const plugin = useAppStore
    .getState()
    .plugins.find((p) => hasAvailableUpdate(entries, p, indexOffers));
  return plugin?.manifest.id ?? null;
}

/** The live count of installed plugins with an update waiting. */
export function usePluginUpdateCount(): number {
  const plugins = useAppStore((s) => s.plugins);
  const entries = usePluginUpdateStore((s) => s.entries);
  const offers = usePluginUpdateStore((s) => s.indexOffers);
  return pluginUpdateCount(plugins, entries, offers);
}

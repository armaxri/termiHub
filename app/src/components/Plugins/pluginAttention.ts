/**
 * Which installed plugins need a look (#9843), for the status-bar plugins chip
 * and the activity bar's Plugins badge (#9853): a failed one, one the host
 * switched off after crashes, one a switch or trust step holds back, and one
 * with an update waiting. The chip counts them and shows the first, as the
 * Agents chip shows the first agent that failed; the badge counts the same
 * plugins in the same tone.
 */
import { autoDisabledReason } from "@/components/Settings/nativePluginSandbox";
import { useAppStore } from "@/store/appStore";
import { usePluginSandbox } from "@/store/usePluginSandbox";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { hasAvailableUpdate, usePluginUpdateStore } from "@/plugins/pluginUpdateStore";
import type { InstalledPlugin } from "@/types/plugin";
import type { CountAttention } from "@/utils/attention";
import {
  pluginCrashed,
  pluginDisplayState,
  pluginDotState,
  pluginLookWords,
  pluginsAttentionTone,
} from "./pluginPresentation";

/** Why a plugin needs a look, in its row's words. */
export type PluginLook = "failed" | "crashed" | "blocked";

/**
 * Why `plugin` needs a look, as its row's mark says it (#8147): "failed" for
 * an error, "blocked" while a switch or trust step holds it back, "crashed"
 * when the host switched it off after crashes. `null` for a plugin that is on
 * or that the user switched off.
 *
 * @param offReason - The host's `autoDisabledReason`, `undefined` when none.
 */
export function pluginLook(
  plugin: InstalledPlugin,
  frontendPluginsEnabled: boolean,
  offReason: string | undefined
): PluginLook | null {
  const state = pluginDisplayState(plugin, frontendPluginsEnabled);
  const dot = pluginDotState(state);
  if (dot === "error") return "failed";
  if (dot === "waiting") return "blocked";
  if (pluginCrashed(state, offReason)) return "crashed";
  return null;
}

/** What {@link pluginAttention} reads besides the plugins. */
export interface PluginAttentionInput {
  frontendPluginsEnabled: boolean;
  /** The host's reason it switched the plugin off, if it did. */
  offReasonOf: (plugin: InstalledPlugin) => string | undefined;
  /** Whether an update waits for the plugin. */
  hasUpdate: (plugin: InstalledPlugin) => boolean;
}

/** The plugins that need a look, counted, and the one to show first. */
export interface PluginAttention {
  failed: number;
  crashed: number;
  blocked: number;
  updates: number;
  /**
   * The plugin a click shows: the first failed or crashed one, else the first
   * blocked one, else the first with an update; `null` when none needs a look.
   */
  lookAt: string | null;
}

/** Count the plugins that need a look and pick the first to show (#9843). */
export function pluginAttention(
  plugins: readonly InstalledPlugin[],
  { frontendPluginsEnabled, offReasonOf, hasUpdate }: PluginAttentionInput
): PluginAttention {
  const looks = plugins.map((p) => pluginLook(p, frontendPluginsEnabled, offReasonOf(p)));
  const updated = plugins.filter(hasUpdate);
  const count = (look: PluginLook) => looks.filter((l) => l === look).length;
  const first = (match: (look: PluginLook | null) => boolean) => {
    const index = looks.findIndex(match);
    return index >= 0 ? plugins[index].manifest.id : null;
  };
  return {
    failed: count("failed"),
    crashed: count("crashed"),
    blocked: count("blocked"),
    updates: updated.length,
    lookAt:
      first((l) => l === "failed" || l === "crashed") ??
      first((l) => l === "blocked") ??
      updated[0]?.manifest.id ??
      null,
  };
}

/**
 * The activity bar's Plugins badge (#9853): the plugins the status-bar chip
 * says, counted and coloured as the chip colours them (red for a failed or
 * crashed plugin, amber for a blocked one or an update), and the button's name
 * in the chip's words ("1 failed, 2 blocked, 1 update available"). `null`
 * when no plugin needs a look.
 */
export function pluginsBadge(attention: PluginAttention): CountAttention | null {
  const tone = pluginsAttentionTone(attention.updates, attention);
  if (!tone) return null;
  const { failed, crashed, blocked, updates } = attention;
  return {
    count: failed + crashed + blocked + updates,
    tone,
    label: `${pluginLookWords(updates, attention).join(", ")}${updates > 0 ? " available" : ""}`,
  };
}

/** The live {@link pluginAttention} of the installed plugins. */
export function usePluginAttention(): PluginAttention {
  const plugins = useAppStore((s) => s.plugins);
  const frontendPluginsEnabled = useProjectedSettings().frontendPluginsEnabled ?? false;
  const sandbox = usePluginSandbox();
  const entries = usePluginUpdateStore((s) => s.entries);
  const offers = usePluginUpdateStore((s) => s.indexOffers);
  return pluginAttention(plugins, {
    frontendPluginsEnabled,
    offReasonOf: (p) => autoDisabledReason(p, sandbox.plugins[p.manifest.id]),
    hasUpdate: (p) => hasAvailableUpdate(entries, p, offers),
  });
}

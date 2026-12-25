import type { PluginProcessStatus } from "@/store/pluginSandboxBridge";
import type { PluginSessionExit } from "@/store/sessionBridge";

/** How a session's sandboxed plugin process failed (#4188). */
export type PluginExitKind = PluginSessionExit["kind"];

/**
 * What a plugin tab whose plugin process failed says, per failure kind: the
 * heading of its pane's crash strip, and the name of its tab's failed mark in
 * the tab strip, the tab list and the command palette (#8288), so the mark
 * never reads "Connection failed" over a plugin that crashed.
 */
export const PLUGIN_EXIT_HEADINGS: Record<PluginExitKind, string> = {
  crashed: "The plugin stopped unexpectedly",
  notResponding: "The plugin stopped responding",
  outOfMemory: "The plugin used too much memory",
  invalidData: "The plugin sent invalid data",
};

/** The heading for a plugin failure kind; an unknown kind reads as a crash. */
export function pluginExitHeading(kind: PluginExitKind): string {
  return PLUGIN_EXIT_HEADINGS[kind] ?? PLUGIN_EXIT_HEADINGS.crashed;
}

/**
 * The one-line exit reason a plugin process failure reads as (#8557): the
 * crash strip's detail box and the plugin page's crash banner both show it, so
 * "Plugin process exited with signal 11" is worded the same in both places.
 */
export function pluginExitReason(message: string): string {
  return message.charAt(0).toUpperCase() + message.slice(1);
}

/**
 * Why a plugin's runner last failed, from its `plugin-sandbox` process status
 * (#8557), in {@link pluginExitReason}'s words; `undefined` when it has not
 * failed or the host stopped it on purpose.
 */
export function lastPluginExitReason(process: PluginProcessStatus | undefined): string | undefined {
  const exit = process?.lastExit;
  if (!exit || exit.kind === "stopped") return undefined;
  return pluginExitReason(exit.message);
}

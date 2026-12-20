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

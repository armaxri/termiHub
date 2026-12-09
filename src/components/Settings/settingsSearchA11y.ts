/**
 * Reaching and hearing the Settings search (#7174): its find key, and what a
 * screen reader hears when the results change — how many settings and
 * shortcuts match, or that nothing does. The visible content switches
 * silently, so that sentence is the only report of it.
 */

/** How long the query must rest before its result count is announced. */
export const SETTINGS_SEARCH_ANNOUNCE_DELAY_MS = 500;

/** The key the announcement is queued under, so a newer count replaces an older one. */
export const SETTINGS_SEARCH_ANNOUNCE_KEY = "settings-search-results";

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/**
 * The sentence for `settings` matching settings and `shortcuts` matching
 * shortcut actions: "3 settings and 2 shortcuts match", "1 setting matches",
 * "No settings or shortcuts match “xyz”". Empty for an empty query.
 */
export function settingsSearchAnnouncement(
  query: string,
  settings: number,
  shortcuts: number
): string {
  const trimmed = query.trim();
  if (!trimmed) return "";
  if (settings === 0 && shortcuts === 0) return `No settings or shortcuts match “${trimmed}”`;
  if (shortcuts === 0)
    return `${count(settings, "setting")} ${settings === 1 ? "matches" : "match"}`;
  if (settings === 0) {
    return `${count(shortcuts, "shortcut")} ${shortcuts === 1 ? "matches" : "match"}`;
  }
  return `${count(settings, "setting")} and ${count(shortcuts, "shortcut")} match`;
}

/**
 * Whether `e` is the Settings find key, Cmd+F on macOS and Ctrl+F elsewhere
 * (#7174). The physical F key counts too, for layouts whose F types another
 * letter.
 */
export function isSettingsFindKey(
  e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  mac: boolean
): boolean {
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.altKey || e.shiftKey) return false;
  return e.key.toLowerCase() === "f" || e.code === "KeyF";
}

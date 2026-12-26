/**
 * Reaching and hearing the Settings search (#7174): its find key, and what a
 * screen reader hears when the results change — how many settings and
 * shortcuts match, or that nothing does. The visible content switches
 * silently, so that sentence is the only report of it.
 */

/** How long the query must rest before its result count is announced. */
export const SETTINGS_SEARCH_ANNOUNCE_DELAY_MS = 500;
import { noResultsLabel } from "@/utils/searchHighlight";
import { isChangedFilterQuery, searchWords } from "./settingsRegistry";

/** The key the announcement is queued under, so a newer count replaces an older one. */
export const SETTINGS_SEARCH_ANNOUNCE_KEY = "settings-search-results";

/**
 * What a Settings search that found nothing says, on screen and to a screen
 * reader alike (#9230): "No settings or shortcuts match “x”.", or for the
 * "changed" filter that every setting is at its default.
 */
export function settingsNoResultsTitle(query: string): string {
  if (!isChangedFilterQuery(query)) return noResultsLabel("settings or shortcuts", query);
  return searchWords(query).length === 1
    ? "Every setting is at its default."
    : noResultsLabel("changed settings", query);
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/**
 * The sentence for `settings` matching settings and `shortcuts` matching
 * shortcut actions: "3 settings and 2 shortcuts match", "1 setting matches",
 * "No settings or shortcuts match “xyz”." ({@link settingsNoResultsTitle}).
 * Empty for an empty query.
 */
export function settingsSearchAnnouncement(
  query: string,
  settings: number,
  shortcuts: number
): string {
  const trimmed = query.trim();
  if (!trimmed) return "";
  // The one report of nothing found: the empty state stays silent (#9230).
  if (settings === 0 && shortcuts === 0) return settingsNoResultsTitle(trimmed);
  if (shortcuts === 0)
    return `${count(settings, "setting")} ${settings === 1 ? "matches" : "match"}`;
  if (settings === 0) {
    return `${count(shortcuts, "shortcut")} ${shortcuts === 1 ? "matches" : "match"}`;
  }
  return `${count(settings, "setting")} and ${count(shortcuts, "shortcut")} match`;
}

/**
 * Whether `e` is the Settings find key, Cmd+F on macOS and Ctrl+F elsewhere
 * (#7174): the one find key every search field shares (#8576).
 */
export { isFindKey as isSettingsFindKey } from "@/utils/findKey";

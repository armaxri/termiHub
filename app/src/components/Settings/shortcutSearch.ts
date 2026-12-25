/**
 * Keyboard-shortcut actions as Settings search results (#7139). Typing an
 * action's name ("toggle sidebar", "split") into the Settings search lists the
 * matching actions with their keys; choosing one opens Settings ▸ Keyboard with
 * its shortcut search filled in.
 */
import {
  formatActionBindings,
  getDefaultBindings,
  isActionCustomized,
} from "@/services/keybindings";
import type { KeyBinding, ShortcutCategory } from "@/types/keybindings";
import { isShortcutCategoryVisible } from "@/utils/experimentalTypes";
import { CHANGED_FILTER_WORDS, containsEveryWord, searchWords } from "./settingsRegistry";

/** One shortcut action as the Settings search lists it. */
export interface ShortcutSearchResult {
  /** The action id, e.g. `toggle-sidebar`. */
  action: string;
  /** The action's name, as the Keyboard page shows it. */
  label: string;
  /** The keys it is bound to now, or `null` when it is unbound. */
  keys: string | null;
}

/** Each shortcut group's name on the Keyboard page, so "navigation" finds its rows. */
export const SHORTCUT_CATEGORY_LABELS: Record<ShortcutCategory, string> = {
  general: "General",
  clipboard: "Clipboard",
  terminal: "Terminal",
  navigation: "Navigation / split",
  "tab-groups": "Tab groups",
  editor: "File editor",
  "remote-desktop": "Remote desktop",
};

/**
 * Words people use for an action that its name does not contain. "New tab"
 * is how most apps name what termiHub calls "New terminal".
 */
const ACTION_ALIASES: Record<string, string[]> = {
  "new-terminal": ["new tab", "open tab"],
  "command-palette": ["commands", "quick open"],
  "toggle-sidebar": ["hide sidebar", "show sidebar"],
  "close-tab": ["close terminal"],
};

/**
 * The searchable text of a shortcut action: its name, id, group and the
 * group's name, and its aliases. Not its keys, so "ctrl" does not list every
 * shortcut; the Keyboard page's own search finds keys.
 */
export function shortcutSearchText(binding: KeyBinding): string {
  return [
    binding.label,
    ...(binding.formerLabels ?? []),
    binding.action.replace(/-/g, " "),
    binding.category,
    SHORTCUT_CATEGORY_LABELS[binding.category],
    ...(ACTION_ALIASES[binding.action] ?? []),
  ].join(" ");
}

/**
 * The shortcut actions whose text contains every word of `query`, in any
 * order, in the Keyboard page's order. Remote-desktop actions are left out
 * while experimental features are off, as the Keyboard page leaves them out
 * (#5365). An empty query finds nothing: the actions are results, not a list.
 */
export function searchShortcutActions(
  query: string,
  { experimental = false }: { experimental?: boolean } = {}
): ShortcutSearchResult[] {
  const words = searchWords(query);
  if (words.length === 0) return [];
  return getDefaultBindings()
    .filter((binding) => isShortcutCategoryVisible(binding.category, experimental))
    .filter((binding) => containsEveryWord(shortcutSearchText(binding), words))
    .map((binding) => ({
      action: binding.action,
      label: binding.label,
      keys: formatActionBindings(binding.action),
    }));
}

/**
 * The shortcut actions the user changed from their default (#8912), for the
 * Settings "changed" filter: every word of `query` besides the filter words
 * must match, as {@link searchShortcutActions} matches. An action counts as
 * changed where the Keyboard page offers "Reset to default"
 * (`isActionCustomized`), so the Changed chip's count and the page agree.
 */
export function changedShortcutActions(
  query: string,
  { experimental = false }: { experimental?: boolean } = {}
): ShortcutSearchResult[] {
  const words = searchWords(query).filter((word) => !CHANGED_FILTER_WORDS.includes(word));
  return getDefaultBindings()
    .filter((binding) => isShortcutCategoryVisible(binding.category, experimental))
    .filter((binding) => isActionCustomized(binding.action))
    .filter((binding) => containsEveryWord(shortcutSearchText(binding), words))
    .map((binding) => ({
      action: binding.action,
      label: binding.label,
      keys: formatActionBindings(binding.action),
    }));
}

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
import type { KeyBinding } from "@/types/keybindings";
import { isShortcutCategoryVisible } from "@/utils/experimentalTypes";
import {
  SHORTCUT_CATEGORY_LABELS,
  shortcutNameFields,
  shortcutNameMatchesQuery,
} from "@/components/KeyboardShortcuts/shortcutSearch";
import { CHANGED_FILTER_WORDS, searchWords } from "./settingsRegistry";

/** One shortcut action as the Settings search lists it. */
export interface ShortcutSearchResult {
  /** The action id, e.g. `toggle-sidebar`. */
  action: string;
  /** The action's name, as the Keyboard page shows it. */
  label: string;
  /** The keys it is bound to now, or `null` when it is unbound. */
  keys: string | null;
}

export { SHORTCUT_CATEGORY_LABELS };

/**
 * The searchable text of a shortcut action: its name, former names, id,
 * group and the group's name, and its aliases, the words every shortcut
 * search finds it by (#9143). Not its keys, so "ctrl" does not list every
 * shortcut; the Keyboard page's own search finds keys.
 */
export function shortcutSearchText(binding: KeyBinding): string {
  return shortcutNameFields(binding).join(" ");
}

/**
 * The shortcut actions whose words contain every word of `query`, in any
 * order, in the Keyboard page's order, matched as every shortcut search
 * matches names (#9143). Remote-desktop actions are left out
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
    .filter((binding) => shortcutNameMatchesQuery(binding, query))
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
    .filter((binding) => shortcutNameMatchesQuery(binding, words.join(" ")))
    .map((binding) => ({
      action: binding.action,
      label: binding.label,
      keys: formatActionBindings(binding.action),
    }));
}

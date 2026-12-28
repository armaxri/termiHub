/**
 * The one word for an action that has no shortcut (#8538): the shortcuts
 * overlay, Settings ▸ Keyboard and the cheat sheet all say it. "Not set", not
 * "unbound": no key is called that, and it reads as plain language (#6478).
 */
export const UNSET_SHORTCUT_TEXT = "Not set";

/**
 * How many actions have no key, in plain words (#9775). The shortcuts overlay
 * and the cheat sheet list only actions with a key and end with this line.
 */
export function unsetShortcutsSentence(count: number): string {
  return count === 1 ? "1 action has no key." : `${count} actions have no key.`;
}

/** Where a key is set, after {@link unsetShortcutsSentence} (#9775). */
export const SET_UNSET_SHORTCUT_TEXT = "Set one in Settings ▸ Keyboard";

import type { KeyCombo } from "@/types/keybindings";

/**
 * Whether `e` is the find key a search field answers to, Cmd+F on macOS and
 * Ctrl+F elsewhere: Settings (#7174) and every sidebar view (#8576). The
 * physical F key counts too, for layouts whose F types another letter.
 *
 * The key is bound by the panel that owns the search, never globally, so a
 * focused terminal keeps Cmd+F for its own find.
 */
export function isFindKey(
  e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  mac: boolean
): boolean {
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.altKey || e.shiftKey) return false;
  return e.key.toLowerCase() === "f" || e.code === "KeyF";
}

/** A find bar's option that has a key of its own (#9457). */
export type FindOption = "caseSensitive" | "wholeWord" | "regex";

/** The letter of each option's key, as the editor's find (Monaco) binds it. */
const FIND_OPTION_LETTERS: Record<FindOption, string> = {
  caseSensitive: "C",
  wholeWord: "W",
  regex: "R",
};

const FIND_OPTION_BY_LETTER: Record<string, FindOption> = {
  C: "caseSensitive",
  W: "wholeWord",
  R: "regex",
};

/**
 * The find option `e` toggles, or `null` (#9457): the editor's find keys,
 * Alt+C / Alt+W / Alt+R, and Cmd+Option+C / W / R on macOS, where Option
 * alone types a character. The physical key counts too, for Option+C typing
 * "ç". AltGr never counts, so a German or French character typed with it
 * stays in the field.
 */
export function findOptionKey(
  e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"> & {
    getModifierState?(key: "AltGraph"): boolean;
  },
  mac: boolean
): FindOption | null {
  if (!e.altKey || e.ctrlKey || e.shiftKey || e.metaKey !== mac) return null;
  if (e.getModifierState?.("AltGraph")) return null;
  const letter = /^[a-z]$/i.test(e.key)
    ? e.key.toUpperCase()
    : /^Key[A-Z]$/.test(e.code)
      ? e.code.slice(3)
      : "";
  return FIND_OPTION_BY_LETTER[letter] ?? null;
}

/** `option`'s key as a combo, for display (#9457). */
export function findOptionCombo(option: FindOption, mac: boolean): KeyCombo {
  return mac
    ? { key: FIND_OPTION_LETTERS[option], alt: true, meta: true }
    : { key: FIND_OPTION_LETTERS[option], alt: true };
}

/** `option`'s key in `aria-keyshortcuts` form: "Alt+C", or "Meta+Alt+C" on macOS. */
export function findOptionAriaKeyShortcut(option: FindOption, mac: boolean): string {
  return `${mac ? "Meta+" : ""}Alt+${FIND_OPTION_LETTERS[option]}`;
}

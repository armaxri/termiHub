import {
  CHORD_STEP_SEPARATOR,
  formatActionBindings,
  formatComboForDisplay,
} from "@/services/keybindings";
import type { KeyBinding, ShortcutCategory } from "@/types/keybindings";
import { textFieldsMatchQuery } from "@/utils/searchMatching";
import { isMac } from "@/utils/platform";
import { paletteCommandAliases } from "@/services/commands";

/**
 * The one shortcut search (#6905, #9143): "what does this key do?" and "where
 * is the shortcut for X?". The shortcuts overlay, the Keyboard page's table and
 * the Settings search all match shortcuts here, so a search finds the same rows
 * in each of them.
 *
 * A key text ("Ctrl+Shift+W", "Cmd+P / Cmd+Shift+P", "Cmd+K, then Cmd+S") and the
 * search text are both read as sets of key names, so the search finds a key
 * however it is written: `ctrl shift w`, `Ctrl+Shift+W`, `⌘⇧W`, `Strg+Umschalt+W`.
 */

/** Names and symbols of a key, mapped to the one name the matcher compares. */
const KEY_ALIASES: Record<string, string> = {
  // Modifiers: the platform's names and symbols, and the German key caps.
  ctrl: "ctrl",
  control: "ctrl",
  ctl: "ctrl",
  strg: "ctrl",
  "⌃": "ctrl",
  cmd: "cmd",
  command: "cmd",
  meta: "cmd",
  super: "cmd",
  win: "cmd",
  befehl: "cmd",
  befehlstaste: "cmd",
  "⌘": "cmd",
  shift: "shift",
  umschalt: "shift",
  umschalttaste: "shift",
  hochstelltaste: "shift",
  "⇧": "shift",
  alt: "alt",
  option: "alt",
  opt: "alt",
  wahl: "alt",
  wahltaste: "alt",
  "⌥": "alt",
  // Named keys.
  esc: "esc",
  escape: "esc",
  "⎋": "esc",
  enter: "enter",
  return: "enter",
  eingabe: "enter",
  eingabetaste: "enter",
  "↵": "enter",
  "⏎": "enter",
  "↩": "enter",
  space: "space",
  leertaste: "space",
  leer: "space",
  "␣": "space",
  tab: "tab",
  tabulator: "tab",
  "⇥": "tab",
  backspace: "backspace",
  rücktaste: "backspace",
  "⌫": "backspace",
  delete: "delete",
  del: "delete",
  entf: "delete",
  "⌦": "delete",
  insert: "insert",
  ins: "insert",
  einfg: "insert",
  home: "home",
  pos1: "home",
  "↖": "home",
  end: "end",
  ende: "end",
  "↘": "end",
  pageup: "pageup",
  pgup: "pageup",
  bildauf: "pageup",
  "bild↑": "pageup",
  "⇞": "pageup",
  pagedown: "pagedown",
  pgdn: "pagedown",
  bildab: "pagedown",
  "bild↓": "pagedown",
  "⇟": "pagedown",
  up: "up",
  arrowup: "up",
  "↑": "up",
  down: "down",
  arrowdown: "down",
  "↓": "down",
  left: "left",
  arrowleft: "left",
  "←": "left",
  right: "right",
  arrowright: "right",
  "→": "right",
  menu: "contextmenu",
  contextmenu: "contextmenu",
  // German and other layouts type "+" on its own key; bindings name it "="
  // (Ctrl++ is the Ctrl+= text size, #6754).
  "+": "=",
};

/** The key names every written key name maps to: a key a search can name. */
const KNOWN_KEYS = new Set(Object.values(KEY_ALIASES));

/** The modifiers among {@link KNOWN_KEYS}. */
const MODIFIER_KEYS = new Set(["ctrl", "cmd", "shift", "alt"]);

/** Modifier symbols that may be written straight before the key: `⌘⇧W`. */
const PREFIX_SYMBOLS = new Set(["⌘", "⇧", "⌥", "⌃"]);

/** One written key name in the matcher's words. */
function canonicalKey(name: string): string {
  const lower = name.toLowerCase();
  return KEY_ALIASES[lower] ?? lower;
}

/**
 * The key names of one word: `Ctrl+Shift+W` → ctrl, shift, w; `⌘⇧W` → cmd,
 * shift, w; `Ctrl++` → ctrl, =. A trailing single "+" is the separator being
 * typed, not the "+" key, so `ctrl+` still finds every Ctrl key.
 */
function wordKeys(word: string): string[] {
  if (word === "+") return [canonicalKey("+")];
  const plusKey = word.endsWith("++");
  const parts = (plusKey ? word.slice(0, -1) : word).split("+").filter((p) => p !== "");
  if (plusKey) parts.push("+");
  return parts.flatMap((part) => {
    const keys: string[] = [];
    let rest = part;
    while (rest.length > 1 && PREFIX_SYMBOLS.has(rest[0])) {
      keys.push(rest[0]);
      rest = rest.slice(1);
    }
    keys.push(rest);
    return keys.map(canonicalKey);
  });
}

/**
 * The key names of a text, spaces and "+" both separating keys. A lone "+"
 * between words is a separator (`ctrl + w`); as the last word it is the key
 * (`Strg +`).
 */
export function keyNames(text: string): string[] {
  const words = text.split(/\s+/).filter((w) => w !== "");
  return words.flatMap((word, i) => (word === "+" && i < words.length - 1 ? [] : wordKeys(word)));
}

/**
 * Whether the search names a key of `keyText`: every key the search names is
 * part of one of its combos. Alternatives (" / ") are separate combos; a chord
 * ("Cmd+K, then Cmd+S") is one. `ctrl shift w` finds Ctrl+Shift+W, `F1` finds F1 but
 * not F10.
 */
export function keyTextMatchesQuery(keyText: string, query: string): boolean {
  const wanted = keyNames(query);
  if (wanted.length === 0) return false;
  return keyText.split(" / ").some((combo) => {
    const keys = new Set(keyNames(combo.split(CHORD_STEP_SEPARATOR).join(" ")));
    return wanted.every((k) => keys.has(k));
  });
}

/**
 * Whether every word of the search is in `fields`, in any order ("tab new"
 * finds "New tab"), or the search as a whole is (case and accents ignored,
 * {@link textFieldsMatchQuery}). An empty search matches everything.
 */
function wordsMatchQuery(fields: ReadonlyArray<string>, query: string): boolean {
  const normalized = query.trim();
  if (!normalized) return true;
  if (textFieldsMatchQuery([...fields], normalized)) return true;
  const text = fields.join(" ").toLowerCase();
  return normalized
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/**
 * Whether a shortcut row matches the search: by its words (label, action,
 * category, place, every word in any order), or by its keys however they are
 * written ({@link keyTextMatchesQuery}). Keys are compared whole, never as a
 * substring, so `F1` does not find Shift+F10 and `ctrl w` does not find every
 * Ctrl row with a "w" in it (#9143).
 */
export function shortcutMatchesQuery(
  words: ReadonlyArray<string | null | undefined>,
  keyTexts: ReadonlyArray<string>,
  query: string
): boolean {
  const normalized = query.trim();
  if (!normalized) return true;
  const fields = words.filter((f): f is string => typeof f === "string" && f !== "");
  if (wordsMatchQuery(fields, normalized)) return true;
  return keyTexts.some((text) => keyTextMatchesQuery(text, normalized));
}

/** A function key's name: f1 … f24. */
const FUNCTION_KEY = /^f\d{1,2}$/;

/**
 * Whether the search reads as keys, not words (#9143): every word is a key
 * name, and it names a modifier or a function key, or is written as keys, with
 * "+" or a key symbol (`ctrl shift w`, `⌘⇧P`, `Strg+K`, `option`, `F5`, `⌫`).
 * Words that are also key names (`tab`, `end`, `delete`) and plain letters
 * read as words. The Settings search, which finds shortcuts by name only,
 * hands a key search to the Keyboard page.
 */
export function isKeyQuery(query: string): boolean {
  const text = query.trim();
  const keys = keyNames(text);
  if (keys.length === 0) return false;
  const isKey = (k: string) => KNOWN_KEYS.has(k) || FUNCTION_KEY.test(k) || [...k].length === 1;
  if (!keys.every(isKey)) return false;
  const writtenAsKeys = /[+\u2190-\u23ff\u2423]/.test(text);
  return writtenAsKeys || keys.some((k) => MODIFIER_KEYS.has(k) || FUNCTION_KEY.test(k));
}

/** How {@link formatKeyQuery} writes a key name. */
const KEY_DISPLAY_NAMES: Record<string, string> = {
  ctrl: "Ctrl",
  shift: "Shift",
  esc: "Esc",
  enter: "Enter",
  space: "Space",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  contextmenu: "Menu",
};

/**
 * A key search written as the app writes keys (#9143): `ctrl shift w` and
 * `Strg+Umschalt+W` read `Ctrl+Shift+W`, `⌘⇧P` reads `Shift+Cmd+P` on macOS,
 * modifiers first, named and ordered as {@link formatComboForDisplay} does
 * (`option shift p` reads `Option+Shift+P` on macOS, #9144).
 */
export function formatKeyQuery(query: string, mac: boolean = isMac()): string {
  const keys = keyNames(query.trim());
  const has = (k: string) => keys.includes(k);
  const modifiers = keys.some((k) => MODIFIER_KEYS.has(k))
    ? [
        formatComboForDisplay(
          { key: "", ctrl: has("ctrl"), alt: has("alt"), shift: has("shift"), meta: has("cmd") },
          mac
        ),
      ]
    : [];
  const others = keys
    .filter((k) => !MODIFIER_KEYS.has(k))
    .map((k) => KEY_DISPLAY_NAMES[k] ?? k.toUpperCase());
  return [...modifiers, ...others].join("+");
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
 * The words a shortcut is found by: its name (and the shorter name the
 * overlay shows), its former names (#8735), its id (also with spaces), its
 * group and the group's name, and its aliases, a palette command's included.
 * Not its keys: those match as keys
 * ({@link shortcutMatchesQuery}), never as text.
 */
export function shortcutNameFields(binding: KeyBinding): string[] {
  return [
    binding.label,
    ...(binding.displayLabel ? [binding.displayLabel] : []),
    ...(binding.formerLabels ?? []),
    binding.action,
    binding.action.replace(/-/g, " "),
    binding.category,
    SHORTCUT_CATEGORY_LABELS[binding.category],
    ...(ACTION_ALIASES[binding.action] ?? []),
    // A palette command's search words find its row too (#9478).
    ...paletteCommandAliases(binding.action),
  ];
}

/**
 * Whether every word of `query` is in the shortcut's words
 * ({@link shortcutNameFields}) and `extraWords`, in any order: "tab new" and
 * "new tab" both find New terminal. An empty search matches everything.
 */
export function shortcutNameMatchesQuery(
  binding: KeyBinding,
  query: string,
  extraWords: ReadonlyArray<string> = []
): boolean {
  const fields = [...shortcutNameFields(binding), ...extraWords].filter((f) => f !== "");
  return wordsMatchQuery(fields, query);
}

/** Options of {@link bindingMatchesQuery}. */
export interface BindingMatchOptions {
  /** More words the row is found by, e.g. the "Changed" tag it shows. */
  extraWords?: ReadonlyArray<string>;
  /**
   * The key texts the row shows. Default: the action's keys on this platform,
   * user overrides included.
   */
  keyTexts?: ReadonlyArray<string>;
}

/**
 * The shortcut search (#9143): whether a shortcut matches by its words
 * ({@link shortcutNameMatchesQuery}) or by its keys however they are written
 * ({@link keyTextMatchesQuery}). Keys match as a set of key names, never as a
 * substring, so `ctrl w` finds Ctrl+W, not every Ctrl row with a "w" in it.
 * Used by the shortcuts overlay and the Keyboard page's table.
 */
export function bindingMatchesQuery(
  binding: KeyBinding,
  query: string,
  { extraWords = [], keyTexts }: BindingMatchOptions = {}
): boolean {
  const keys = keyTexts ?? [formatActionBindings(binding.action)].filter((k) => k !== null);
  return shortcutMatchesQuery([...shortcutNameFields(binding), ...extraWords], keys, query);
}

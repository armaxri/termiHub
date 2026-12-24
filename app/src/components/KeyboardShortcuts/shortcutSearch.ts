import { CHORD_STEP_SEPARATOR } from "@/services/keybindings";
import { textFieldsMatchQuery } from "@/utils/searchMatching";

/**
 * Key search for the shortcuts overlay (#6905): "what does this key do?".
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
 * Whether a shortcut row matches the search: by its words (label, action,
 * category, place) as a substring, as every list search does, or by its keys
 * however they are written ({@link keyTextMatchesQuery}). Keys are compared
 * whole, never as a substring, so `F1` does not find Shift+F10.
 */
export function shortcutMatchesQuery(
  words: ReadonlyArray<string | null | undefined>,
  keyTexts: ReadonlyArray<string>,
  query: string
): boolean {
  const normalized = query.trim();
  if (!normalized) return true;
  const fields = words.filter((f): f is string => typeof f === "string" && f !== "");
  if (textFieldsMatchQuery(fields, normalized)) return true;
  return keyTexts.some((text) => keyTextMatchesQuery(text, normalized));
}

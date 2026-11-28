/**
 * Formatting helpers for presenting recorded macro steps in the manager UI.
 *
 * A {@link MacroStep} holds raw terminal input — the exact bytes a user typed,
 * including control characters (Enter is `\r`, ESC starts escape sequences).
 * Rendering that verbatim would be invisible or corrupt the layout, so the
 * manager shows a human-readable, single-line preview using caret notation
 * (`^M` for carriage return, `^[` for ESC, …) with a few friendly labels.
 */
import type { MacroStep } from "@/types/macro";
import { KEY_GROUPS, SPOKEN } from "./keyNames";

/** Friendly labels for the most common control characters typed in a terminal. */
const NAMED_CONTROLS: Record<string, string> = {
  "\r": "⏎",
  "\n": "⏎",
  "\t": "⇥",
  "\x1b": "⎋",
  "\x7f": "⌫",
};

/**
 * Render a single control/non-printable character as a readable token. Named
 * controls (Enter, Tab, ESC, Backspace) use a glyph; every other control byte
 * uses caret notation (`^A` … `^_`), and anything else falls back to a hex
 * escape so the preview is always printable and unambiguous.
 */
function formatControlChar(ch: string): string {
  const named = NAMED_CONTROLS[ch];
  if (named) return named;
  const ctrl = ctrlLetter(ch);
  if (ctrl) return ctrl;
  const code = ch.codePointAt(0) ?? 0;
  if (code < 0x20) {
    // Caret notation: control char + 0x40 (e.g. 0x03 → "^C").
    return `^${String.fromCharCode(code + 0x40)}`;
  }
  if (code === 0x7f) return "^?";
  return `\\x${code.toString(16).padStart(2, "0")}`;
}

/** The Control key glyph, as on the key itself. */
const CTRL = "⌃";

/**
 * `⌃C` for Ctrl+C: a Ctrl+letter key (0x01–0x1a) as the collapsed step and the
 * open step both write it (live review editor-1); `null` for any other character.
 * Tab, LF and Enter have names of their own.
 */
function ctrlLetter(ch: string): string | null {
  const code = ch.codePointAt(0) ?? 0;
  if (code < 0x01 || code > 0x1a || ch === "\t" || ch === "\n" || ch === "\r") return null;
  return `${CTRL}${String.fromCharCode(code + 0x40)}`;
}

/**
 * Produce a readable, single-line preview of a step's recorded input. Printable
 * characters pass through; control and non-printable characters are replaced
 * with a caret/glyph token. The result is truncated with an ellipsis when it
 * exceeds {@link maxLength} so long steps never blow out the row width.
 *
 * @param data      The step's raw recorded input.
 * @param maxLength Maximum preview length before truncation (default 80).
 */
export function formatMacroStepData(data: string, maxLength = 80): string {
  let out = "";
  for (const ch of data) {
    const code = ch.codePointAt(0) ?? 0;
    out += code < 0x20 || code === 0x7f ? formatControlChar(ch) : ch;
  }
  if (out.length > maxLength) {
    return `${out.slice(0, maxLength - 1)}…`;
  }
  return out;
}

/** How many input lines the macro row's step-list tooltip shows before "…". */
export const MAX_PREVIEW_LINES = 12;

/**
 * Split a macro's recorded input into the lines it types (R-112, #5680): the
 * steps' data is joined and cut at each Enter / line feed, so a keystroke-by-
 * keystroke recording and a hand-authored one-line-per-step macro both read
 * as the commands they send. Each line is made printable with
 * {@link formatMacroStepData} (control keys other than Enter keep their
 * glyph / caret token); blank lines are dropped.
 *
 * The macro row shows the first line; its tooltip lists the rest.
 *
 * @param steps     The macro's recorded steps.
 * @param maxLength Maximum length of each line before truncation.
 */
export function macroPreviewLines(steps: MacroStep[], maxLength = 80): string[] {
  return steps
    .map((s) => s.data)
    .join("")
    .split(/\r\n|\r|\n/)
    .map((line) => formatMacroStepData(line, maxLength))
    .filter((line) => line.trim().length > 0);
}

/*
 * ── Editable escape notation (PROD-039) ─────────────────────────────────────
 *
 * The editor lets a user type or correct a step's input by hand. Raw control
 * characters cannot be typed into (or safely shown in) a text field, so a step
 * is edited in a small, lossless backslash notation:
 *
 *   ⏎ or \r  Enter (carriage return)   \n  line feed   ⇥ or \t  Tab
 *   ⎋ or \e  Escape (ESC, 0x1b)        \\  a literal backslash
 *   \xHH  any byte/code unit 0x00–0xFF given as two hex digits
 *   \⏎ \⇥ \⎋  that character itself
 *
 * The keys with a glyph show as it, as in the collapsed row (A-030).
 *
 * `escapeMacroStepData` renders recorded data into that notation and
 * `parseMacroStepText` turns the notation back into the raw input played into
 * the terminal. They are exact inverses: `parse(escape(d)) === d` for every
 * string `d`, so an untouched recorded step is saved back byte-identical.
 */

/** Named escapes emitted/accepted by the editable notation. */
const ESCAPE_OUT: Record<string, string> = {
  "\\": "\\\\",
  "\r": "⏎",
  "\n": "\\n",
  "\t": "⇥",
  "\x1b": "⎋",
  "⏎": "\\⏎",
  "⇥": "\\⇥",
  "⎋": "\\⎋",
  [CTRL]: `\\${CTRL}`,
};

/** The glyphs a key is written as. */
const GLYPH_IN: Record<string, string> = { "⏎": "\r", "⇥": "\t", "⎋": "\x1b" };

const ESCAPE_IN: Record<string, string> = {
  "\\": "\\",
  r: "\r",
  n: "\n",
  t: "\t",
  e: "\x1b",
  "⏎": "⏎",
  "⇥": "⇥",
  "⎋": "⎋",
  [CTRL]: CTRL,
};

/**
 * Render a step's raw input as editable text: printable characters pass
 * through, a backslash is doubled, Enter/Tab/ESC use their glyphs, LF `\n`, and
 * every other control character (0x00–0x1f, 0x7f) becomes `\xHH`. The result
 * contains no control characters, so it is safe to put in an input field.
 */
export function escapeMacroStepData(data: string): string {
  let out = "";
  for (const ch of data) {
    const named = ESCAPE_OUT[ch];
    if (named) {
      out += named;
      continue;
    }
    const ctrl = ctrlLetter(ch);
    if (ctrl) {
      out += ctrl;
      continue;
    }
    const code = ch.codePointAt(0) ?? 0;
    out += code < 0x20 || code === 0x7f ? `\\x${code.toString(16).padStart(2, "0")}` : ch;
  }
  return out;
}

/** Result of {@link parseMacroStepText}. */
export type MacroStepParseResult = { ok: true; data: string } | { ok: false; error: string };

/**
 * Parse editable step text (see {@link escapeMacroStepData}) back into the raw
 * input a step plays into the terminal. Rejects an unknown escape (`\q`), a
 * malformed hex escape (`\x4`, `\xZZ`) and a dangling trailing backslash with a
 * message naming the offending sequence, so the editor can block Save.
 */
export function parseMacroStepText(text: string): MacroStepParseResult {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    // ⌃ and a letter is that Ctrl key; a ⌃ alone is itself.
    if (ch === CTRL && /^[A-Za-z]$/.test(text[i + 1] ?? "")) {
      out += String.fromCharCode(text[i + 1].toUpperCase().charCodeAt(0) - 0x40);
      i += 1;
      continue;
    }
    if (ch !== "\\") {
      out += GLYPH_IN[ch] ?? ch;
      continue;
    }
    const next = text[i + 1];
    if (next === undefined) {
      return { ok: false, error: "Trailing backslash — use \\\\ for a literal backslash." };
    }
    if (next === "x") {
      const hex = text.slice(i + 2, i + 4);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
        return { ok: false, error: `Invalid hex escape "\\x${hex}" — use two hex digits.` };
      }
      out += String.fromCharCode(parseInt(hex, 16));
      i += 3;
      continue;
    }
    const mapped = ESCAPE_IN[next];
    if (mapped === undefined) {
      return {
        ok: false,
        error: `Unknown escape "\\${next}" — use \\r, \\n, \\t, \\e, \\xHH or \\\\.`,
      };
    }
    out += mapped;
    i += 1;
  }
  return { ok: true, data: out };
}

/*
 * ── Key chips (#6212) ──────────────────────────────────────────────────────
 *
 * Where keys are shown rather than edited — a collapsed Type keys step, a row
 * of keys not being edited — every key without a letter is one named chip
 * (Enter, Ctrl+C, Tab, Esc, ↑, F5 …): never a glyph, a caret token or an
 * escape like `\x03`.
 */

/** A run of printable text, or one key shown as a chip. */
export type KeyToken =
  | { kind: "text"; text: string }
  | {
      kind: "key";
      /** What the chip shows: `Enter`, `Ctrl+C`, `↑`. */
      name: string;
      /** What a screen reader says: `Arrow up` for `↑`, else the name. */
      spoken: string;
    };

/** The multi-byte keys of the palette, longest first so `⎋[15~` beats `⎋`. */
const SEQUENCES: readonly { data: string; name: string }[] = KEY_GROUPS.flatMap((g) => g.keys)
  .filter((k) => k.data.length > 1)
  .sort((a, b) => b.data.length - a.data.length);

/** Names of the single control characters that have one of their own. */
const CONTROL_NAMES: Record<string, string> = {
  "\r": "Enter",
  "\n": "Line feed",
  "\t": "Tab",
  "\x1b": "Esc",
  "\x7f": "Backspace",
};

/** The chip name of one control character (0x00–0x1f, 0x7f). */
function controlName(ch: string): string {
  const named = CONTROL_NAMES[ch];
  if (named) return named;
  // Every other C0 byte is Ctrl and the character 0x40 above it: Ctrl+C, Ctrl+@, Ctrl+].
  return `Ctrl+${String.fromCharCode((ch.codePointAt(0) ?? 0) + 0x40)}`;
}

const isControl = (ch: string): boolean => {
  const code = ch.codePointAt(0) ?? 0;
  return code < 0x20 || code === 0x7f;
};

/**
 * Split a step's raw input into printable text and named keys. A known key
 * sequence (an arrow, F5, Delete) is one key; any other control character is a
 * key of its own; printable characters run together as text.
 */
export function keyTokens(data: string): KeyToken[] {
  const tokens: KeyToken[] = [];
  const key = (name: string) => tokens.push({ kind: "key", name, spoken: SPOKEN[name] ?? name });
  let text = "";
  let i = 0;
  while (i < data.length) {
    const seq = data[i] === "\x1b" ? SEQUENCES.find((s) => data.startsWith(s.data, i)) : undefined;
    const ch = String.fromCodePoint(data.codePointAt(i) ?? 0);
    if (seq || isControl(ch)) {
      if (text) tokens.push({ kind: "text", text });
      text = "";
      key(seq ? seq.name : controlName(ch));
      i += seq ? seq.data.length : 1;
      continue;
    }
    text += ch;
    i += ch.length;
  }
  if (text) tokens.push({ kind: "text", text });
  return tokens;
}

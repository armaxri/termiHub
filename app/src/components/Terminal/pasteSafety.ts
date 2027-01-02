/**
 * Paste safety checks (#6748): the one decision every terminal paste path makes
 * before the text reaches a session — whether to ask first, and why.
 *
 * Every paste trigger (Cmd/Ctrl+V, the context-menu Paste, the right-click quick
 * paste, and later middle-click paste, #6755) funnels through
 * `pasteToTerminal`, which calls {@link pasteConfirmKind}. Keep new paste paths
 * on that funnel so they inherit the same checks.
 */

/** Pastes longer than this many characters always ask first. */
export const LARGE_PASTE_THRESHOLD = 5000;

/**
 * "Paste as one line" is offered only up to this many characters: joining a
 * huge paste into one command line is never what the user meant.
 */
export const ONE_LINE_PASTE_MAX = LARGE_PASTE_THRESHOLD;

/**
 * How many lines the confirmation's scrolling preview holds before "…and N
 * more lines not shown" (#10230): generous, so the user can read every line the
 * dialog asks about in all but huge pastes.
 */
export const PASTE_PREVIEW_LINES = 500;

/**
 * Longest preview line shown; longer lines are cut with an ellipsis, followed
 * by any control characters the cut part holds, so none is ever hidden (#10230).
 */
export const PASTE_PREVIEW_LINE_MAX = 1000;

/**
 * Why a paste asks first:
 *
 * - `broadcast` — a multi-line paste broadcast input would send to several
 *   terminals at once (#3443).
 * - `multi-line` — the text holds a line break and the target terminal has
 *   bracketed paste off, so each line runs as a command as it arrives.
 * - `control-chars` — the text holds control characters (ESC, ^C, ^D, …) that
 *   could drive the receiving program, so it asks whatever the bracketed-paste
 *   state or the multi-line opt-out (#7758).
 * - `large` — the text is longer than {@link LARGE_PASTE_THRESHOLD}.
 * - `none` — paste straight away.
 */
export type PasteConfirmKind = "none" | "broadcast" | "control-chars" | "multi-line" | "large";

/** What the paste confirmation shows about the paste it guards. */
export interface PasteConfirmDetails {
  /** Why the paste asks first. */
  kind: Exclude<PasteConfirmKind, "none">;
  /** The clipboard text, for the line count and preview. */
  text: string;
  /** The receiving terminal's tab title, when known. */
  targetName?: string;
}

/** Inputs to {@link pasteConfirmKind}. */
export interface PasteConfirmInput {
  /** The clipboard text about to be pasted. */
  text: string;
  /**
   * Whether every receiving terminal has bracketed paste on. With it on the
   * program receives the paste as text and does not run it line by line.
   */
  bracketedPaste: boolean;
  /** Broadcast targets a multi-line paste would reach (0 when not broadcasting). */
  broadcastTargetCount: number;
  /** The `warnMultiLinePaste` setting (default on). */
  warnMultiLinePaste: boolean;
}

/** Whether `text` holds a line break (CR, LF or CRLF). */
export function hasLineBreak(text: string): boolean {
  return /[\r\n]/.test(text);
}

/** The bracketed-paste start marker. */
export const PASTE_START = "\x1b[200~";
/** The bracketed-paste end marker. */
export const PASTE_END = "\x1b[201~";

// eslint-disable-next-line no-control-regex
const PASTE_MARKER_RE = /\x1b\[20[01]~/g;
// eslint-disable-next-line no-control-regex
const ESC_RE = /\x1b/g;

/**
 * Control characters a paste must not carry unseen (#7758): C0 controls other
 * than tab, LF and CR, plus DEL and the C1 controls.
 */
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE_G = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

/**
 * `text` with every embedded bracketed-paste start/end marker removed, so a
 * pasted `ESC[201~` cannot end paste mode early (#7758).
 */
export function stripPasteMarkers(text: string): string {
  return text.replace(PASTE_MARKER_RE, "");
}

/**
 * `text` wrapped as one bracketed paste. The markers and every remaining ESC
 * byte are removed first, as xterm.js, iTerm2, kitty and Windows Terminal do:
 * a bracketed paste never needs ESC, and dropping it means no marker, whole or
 * reassembled, can end the paste early and run the rest as typed keys (#7758).
 */
export function bracketPaste(text: string): string {
  return `${PASTE_START}${stripPasteMarkers(text).replace(ESC_RE, "")}${PASTE_END}`;
}

/** Whether `text` holds control characters other than tab and line breaks. */
export function hasControlChars(text: string): boolean {
  return CONTROL_CHAR_RE.test(text);
}

/**
 * `text` without its control characters ("Paste without control characters"):
 * paste markers go whole, other controls byte by byte; tabs and line breaks stay.
 */
export function stripControlChars(text: string): string {
  return stripPasteMarkers(text).replace(CONTROL_CHAR_RE_G, "");
}

/**
 * How one control character reads in the paste preview: ESC as `␛`, other C0
 * controls in caret notation (`^C`), DEL as `^?`, C1 controls as `<9B>`.
 */
export function controlCharLabel(ch: string): string {
  const code = ch.charCodeAt(0);
  if (code === 0x1b) return "\u241b";
  if (code < 0x20) return `^${String.fromCharCode(code + 0x40)}`;
  if (code === 0x7f) return "^?";
  return `<${code.toString(16).toUpperCase()}>`;
}

/** A preview line split into plain text and visible control characters. */
export type PreviewSegment = { text: string; control: boolean };

/** Split `line` into plain runs and control characters shown with {@link controlCharLabel}. */
export function controlCharSegments(line: string): PreviewSegment[] {
  const segments: PreviewSegment[] = [];
  let plain = "";
  for (const ch of line) {
    if (CONTROL_CHAR_RE.test(ch)) {
      if (plain) segments.push({ text: plain, control: false });
      plain = "";
      segments.push({ text: controlCharLabel(ch), control: true });
    } else {
      plain += ch;
    }
  }
  if (plain) segments.push({ text: plain, control: false });
  return segments;
}

/** `text` with every control character shown visibly (tabs and line breaks kept). */
export function showControlChars(text: string): string {
  return controlCharSegments(text)
    .map((s) => s.text)
    .join("");
}

/** Split `text` into lines; a trailing line break does not add an empty line. */
export function splitPasteLines(text: string): string[] {
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** The number of lines in `text` (at least 1 for non-empty text). */
export function countPasteLines(text: string): number {
  return splitPasteLines(text).length;
}

/** One preview line cut to {@link PASTE_PREVIEW_LINE_MAX}, keeping its control characters. */
function cutPreviewLine(line: string): string {
  if (line.length <= PASTE_PREVIEW_LINE_MAX) return line;
  const hiddenControls = line.slice(PASTE_PREVIEW_LINE_MAX).match(CONTROL_CHAR_RE_G) ?? [];
  return `${line.slice(0, PASTE_PREVIEW_LINE_MAX)}…${hiddenControls.join("")}`;
}

/**
 * The first `maxLines` lines of `text` as typed, each cut to
 * {@link PASTE_PREVIEW_LINE_MAX} characters with an ellipsis. A cut line keeps
 * the control characters of its cut part after the ellipsis.
 */
export function pastePreviewRawLines(
  text: string,
  maxLines: number = PASTE_PREVIEW_LINES
): string[] {
  return splitPasteLines(text).slice(0, maxLines).map(cutPreviewLine);
}

/**
 * The 1-based numbers of the lines of `text` that hold control characters
 * (#10230), so the confirmation can name them and open on the first one.
 */
export function controlCharLines(text: string): number[] {
  const numbers: number[] = [];
  splitPasteLines(text).forEach((line, i) => {
    if (CONTROL_CHAR_RE.test(line)) numbers.push(i + 1);
  });
  return numbers;
}

/** How many line numbers {@link lineNumbersLabel} names before "and N more". */
export const LINE_NUMBERS_NAMED = 5;

/**
 * Line numbers as a phrase: "line 9", "lines 9 and 11", "lines 2, 5 and 9";
 * past {@link LINE_NUMBERS_NAMED} numbers, "lines 1, 2, 3, 4, 5 and 3 more".
 */
export function lineNumbersLabel(numbers: number[], locale?: string): string {
  const fmt = (n: number) => n.toLocaleString(locale);
  if (numbers.length === 1) return `line ${fmt(numbers[0])}`;
  const named = numbers.slice(0, LINE_NUMBERS_NAMED).map(fmt);
  const rest = numbers.length - named.length;
  const last = rest > 0 ? `${rest.toLocaleString(locale)} more` : named.pop()!;
  return `lines ${named.join(", ")} and ${last}`;
}

/**
 * A read-only preview of `text`: its lines up to `maxLines`, plus how many are
 * left. Control characters show visibly (`␛`, `^C`, #7758).
 */
export function pastePreview(
  text: string,
  maxLines: number = PASTE_PREVIEW_LINES
): { lines: string[]; more: number } {
  const lines = pastePreviewRawLines(text, maxLines).map(showControlChars);
  return { lines, more: Math.max(0, countPasteLines(text) - maxLines) };
}

/**
 * `text` as one line: trailing line breaks dropped, every other line break
 * replaced with a space, so nothing runs until the user presses Enter. Paste
 * markers are dropped too, so none can end a bracketed paste early (#7758).
 */
export function joinPasteLines(text: string): string {
  return stripPasteMarkers(text)
    .replace(/[\r\n]+$/, "")
    .replace(/\r\n|\r|\n/g, " ");
}

/** Whether "Paste as one line" is offered for `text`. */
export function canPasteAsOneLine(text: string): boolean {
  return hasLineBreak(text) && text.length <= ONE_LINE_PASTE_MAX;
}

/**
 * Decide whether a paste asks first, and why. The single paste safety check:
 * every paste path calls it through `pasteToTerminal`.
 */
export function pasteConfirmKind({
  text,
  bracketedPaste,
  broadcastTargetCount,
  warnMultiLinePaste,
}: PasteConfirmInput): PasteConfirmKind {
  // Control characters ask first in every mode: bracketed paste does not make
  // them inert (an embedded ESC[201~ ends it early), and the opt-out covers
  // only line breaks (#7758).
  if (hasControlChars(text)) return "control-chars";
  if (broadcastTargetCount > 1 && hasLineBreak(text)) return "broadcast";
  if (warnMultiLinePaste && !bracketedPaste && hasLineBreak(text)) return "multi-line";
  if (text.length > LARGE_PASTE_THRESHOLD) return "large";
  return "none";
}

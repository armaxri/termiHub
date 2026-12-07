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

/** How many lines the confirmation previews before "…and N more". */
export const PASTE_PREVIEW_LINES = 5;

/** Longest preview line shown; longer lines are cut with an ellipsis. */
export const PASTE_PREVIEW_LINE_MAX = 120;

/**
 * Why a paste asks first:
 *
 * - `broadcast` — a multi-line paste broadcast input would send to several
 *   terminals at once (#3443).
 * - `multi-line` — the text holds a line break and the target terminal has
 *   bracketed paste off, so each line runs as a command as it arrives.
 * - `large` — the text is longer than {@link LARGE_PASTE_THRESHOLD}.
 * - `none` — paste straight away.
 */
export type PasteConfirmKind = "none" | "broadcast" | "multi-line" | "large";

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

/** A short read-only preview of `text`: its first lines plus how many are left. */
export function pastePreview(
  text: string,
  maxLines: number = PASTE_PREVIEW_LINES
): { lines: string[]; more: number } {
  const all = splitPasteLines(text);
  const lines = all
    .slice(0, maxLines)
    .map((line) =>
      line.length > PASTE_PREVIEW_LINE_MAX ? `${line.slice(0, PASTE_PREVIEW_LINE_MAX)}…` : line
    );
  return { lines, more: Math.max(0, all.length - maxLines) };
}

/**
 * `text` as one line: trailing line breaks dropped, every other line break
 * replaced with a space, so nothing runs until the user presses Enter.
 */
export function joinPasteLines(text: string): string {
  return text.replace(/[\r\n]+$/, "").replace(/\r\n|\r|\n/g, " ");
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
  if (broadcastTargetCount > 1 && hasLineBreak(text)) return "broadcast";
  if (warnMultiLinePaste && !bracketedPaste && hasLineBreak(text)) return "multi-line";
  if (text.length > LARGE_PASTE_THRESHOLD) return "large";
  return "none";
}

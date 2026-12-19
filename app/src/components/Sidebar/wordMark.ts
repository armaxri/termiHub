import { createElement, type ReactElement } from "react";
import { Ban } from "lucide-react";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";
import type { TreeRowMarkTone, TreeRowMarkWord } from "./TreeListRow";

/** What a word mark is given: the word it shows and what it says. */
export interface WordMark {
  word: TreeRowMarkWord;
  /** Its tooltip and accessible name: it starts with the word the row shows. */
  text: string;
}

/** Whether `text` starts with `word` as a whole word, case aside ("Offline · …"). */
export function startsWithWord(text: string, word: string): boolean {
  const head = text.slice(0, word.length);
  const next = text.charAt(word.length);
  return head.toLowerCase() === word.toLowerCase() && !/[\p{L}\p{N}]/u.test(next);
}

/**
 * The `word` and `text` of a `TreeRowMark` that shows a word (#8163):
 * one call gives both, so what the mark says (its tooltip, its accessible
 * name) starts with the word the row shows: "Off", "Offline · Its agent is not
 * connected". A first detail that already starts with the word stands as it
 * is ("Waiting for agent · until 14:32"); empty details are left out. Spread
 * it on the mark: `<TreeRowMark {...wordMark("treeRow.mark.off")} />`.
 */
export function wordMark(
  word: TreeRowMarkWord,
  ...details: readonly (string | null | undefined | false)[]
): WordMark {
  const shown = t(word);
  const said = details.filter((detail): detail is string => !!detail && detail.trim() !== "");
  const lead = said.length > 0 && startsWithWord(said[0], shown) ? [] : [shown];
  return { word, text: [...lead, ...said].join(" · ") };
}

/** What a {@link blockedMark} is given: its icon, its tone and what it says. */
export interface BlockedMark {
  /** Its tooltip and accessible name: it starts with "Blocked". */
  text: string;
  /** Amber: it waits for the user to change something; it did not fail. */
  tone: TreeRowMarkTone;
  /** The one glyph for the state, never a failure's triangle. */
  children: ReactElement;
}

/** The word a {@link blockedMark} says first. */
export const BLOCKED_WORD = "treeRow.mark.blocked" satisfies TreeRowMarkWord;

/** The tone of every {@link blockedMark}. */
export const BLOCKED_TONE: TreeRowMarkTone = "warning";

/**
 * What a held-back thing says, wherever it says it (#8205): "Blocked · <why>",
 * the words of a {@link blockedMark}. The editor footer, the run dialog, the
 * palette, step badges and the reasons a run is refused with lead with it, so
 * "cannot run until something changes" has one word, never "Will not run" or
 * "Cannot run". A first detail that already says "Blocked" stands as it is.
 */
export function blockedText(...details: readonly (string | null | undefined | false)[]): string {
  return wordMark(BLOCKED_WORD, ...details).text;
}

/**
 * The one mark for a row held back until something changes (#8200): an
 * automation that cannot run (experimental features or local programs off, a
 * deleted step) and a plugin a switch or trust step holds back. Both lists
 * drew it their own way (a red "no" sign, an amber triangle that read as the
 * plugin's red "Error" triangle but for its colour). It is the amber "no" sign
 * in every list, and what it says starts with "Blocked": "Blocked · Native
 * plugins are switched off. …". Spread it on the mark:
 * `<TreeRowMark {...blockedMark(reason)} testId="…" />`.
 */
export function blockedMark(
  ...details: readonly (string | null | undefined | false)[]
): BlockedMark {
  return {
    text: blockedText(...details),
    tone: BLOCKED_TONE,
    children: createElement(Ban, { size: ICON_SIZE.xs, "aria-hidden": true }),
  };
}

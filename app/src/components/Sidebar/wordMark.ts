import { t } from "@/i18n/catalog";
import type { TreeRowMarkWord } from "./TreeListRow";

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

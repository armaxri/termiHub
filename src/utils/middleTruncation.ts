/**
 * Middle truncation of a one-line label (#5827, #6214). Names that differ only
 * at their end (`History macro be18cb12`, `History macro 4f0a77c3`) read the
 * same when the end is cut, so the label is split into a `head` that may be
 * ellipsized and a `tail` that always stays visible.
 */

/** How many characters at the end of a label stay visible by default. */
export const MIDDLE_TRUNCATION_TAIL_CHARS = 8;

/** A label split for middle truncation. */
export interface MiddleTruncationParts {
  /** The leading part, ellipsized when the label is too narrow. */
  head: string;
  /** The trailing part that is never truncated; empty for a short label. */
  tail: string;
}

/**
 * Split `text` into a truncatable head and the last `tailChars` characters. A
 * label too short to be worth splitting (at most twice the tail) keeps all of
 * it in the head. Splits on code points, so an emoji is never cut in half.
 */
export function splitForMiddleTruncation(
  text: string,
  tailChars: number = MIDDLE_TRUNCATION_TAIL_CHARS
): MiddleTruncationParts {
  const chars = Array.from(text);
  if (tailChars <= 0 || chars.length <= tailChars * 2) return { head: text, tail: "" };
  const cut = chars.length - tailChars;
  return { head: chars.slice(0, cut).join(""), tail: chars.slice(cut).join("") };
}

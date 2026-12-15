import {
  MIDDLE_TRUNCATION_TAIL_CHARS,
  splitNameAmongSiblings,
  splitNamesAmongSiblings,
  type MiddleTruncationParts,
} from "./middleTruncation";

/** Per sibling list, per tail length: its names' splits (#6585). */
const siblingSplitCache = new WeakMap<
  readonly string[],
  Map<number, Map<string, MiddleTruncationParts>>
>();

/**
 * {@link splitNamesAmongSiblings} for one sibling list, computed once per list
 * (#6585) and kept while the list lives. Every row of a level is given the
 * same list (`useSiblingNames` keeps its identity while the names stay the
 * same), so the level is split once and each row only looks itself up,
 * instead of each row comparing itself with every sibling on every render.
 * A list must not be changed in place once it has been split.
 */
export function siblingSplitsFor(
  siblings: readonly string[],
  tailChars: number = MIDDLE_TRUNCATION_TAIL_CHARS
): Map<string, MiddleTruncationParts> {
  let byTail = siblingSplitCache.get(siblings);
  if (!byTail) {
    byTail = new Map();
    siblingSplitCache.set(siblings, byTail);
  }
  let splits = byTail.get(tailChars);
  if (!splits) {
    splits = splitNamesAmongSiblings(siblings, tailChars);
    byTail.set(tailChars, splits);
  }
  return splits;
}

/**
 * {@link splitNameAmongSiblings} through the per-list cache
 * ({@link siblingSplitsFor}). A name missing from `siblings` is split on its
 * own pass against them.
 */
export function splitNameAmongSiblingsCached(
  text: string,
  siblings: readonly string[],
  tailChars: number = MIDDLE_TRUNCATION_TAIL_CHARS
): MiddleTruncationParts {
  return (
    siblingSplitsFor(siblings, tailChars).get(text) ??
    splitNameAmongSiblings(text, siblings, tailChars)
  );
}

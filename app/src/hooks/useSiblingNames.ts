import { useMemo } from "react";

/** Joins names into one memo key; no saved name holds a NUL. */
const SEPARATOR = "\u0000";

/**
 * The names shown at one level of a list (#6461), for a row's sibling-aware
 * middle cut (`siblings` on `TreeLabel` and `TruncatedText`, `siblingNames`
 * on `TreeListRow`).
 * The groups (folders, then rows) are joined in order; the result keeps its
 * identity while the names stay the same, so the rows given it see a stable
 * prop even when their list is rebuilt (a filter, a store update). A level
 * with fewer than two names has nothing to tell apart: `undefined`.
 */
export function useSiblingNames(...names: readonly (readonly string[])[]): string[] | undefined {
  const key = names.flat().join(SEPARATOR);
  const count = names.reduce((sum, group) => sum + group.length, 0);
  return useMemo(() => (count > 1 ? key.split(SEPARATOR) : undefined), [key, count]);
}

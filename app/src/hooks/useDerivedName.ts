import { useMemo } from "react";

/**
 * The name an editor saves when the user types none (#6646, #10150): the
 * connection, tunnel and file-server editors share this one implementation.
 *
 * The suggestion comes from the current fields, so it stays current as they
 * change. It shows as the Name field's placeholder, with
 * {@link DERIVED_NAME_HINT} under it, and is saved while Name is blank,
 * numbered when another item already uses it. A typed name is never replaced;
 * clearing it brings the suggestion back.
 */

/** The hint under a Name field that shows the suggestion. */
export const DERIVED_NAME_HINT = "Named after the target until you type a name.";

/** {@link DERIVED_NAME_HINT} for what is named after its folder (a file server). */
export const DERIVED_NAME_FOLDER_HINT = "Named after the folder until you type a name.";

/** How names are compared for uniqueness: trimmed and lower-cased. */
export function nameKey(name: string): string {
  return name.trim().toLowerCase();
}

/** The names of `names` as a set of {@link nameKey} keys. */
export function takenNameSet(names: Iterable<string>): Set<string> {
  return new Set(Array.from(names, nameKey));
}

/**
 * `base`, or `base 2`, `base 3`, … — the first that no name in `taken`
 * (keyed by {@link nameKey}) already uses, so a derived name never trips a
 * duplicate-name check.
 */
export function uniqueName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(nameKey(base))) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** What {@link useDerivedName} returns. */
export interface DerivedName {
  /** The suggestion, made unique; `""` when the fields suggest none. */
  suggestedName: string;
  /** Whether Name is blank, so the suggestion is the name. */
  nameIsDerived: boolean;
  /** The name to save: the typed one, else the suggestion. */
  name: string;
}

/** {@link useDerivedName} without the memo. */
export function derivedName(
  typed: string,
  suggestion: string | undefined,
  taken: ReadonlySet<string>
): DerivedName {
  const suggestedName = suggestion && suggestion.trim() !== "" ? uniqueName(suggestion, taken) : "";
  const nameIsDerived = typed.trim() === "";
  return { suggestedName, nameIsDerived, name: nameIsDerived ? suggestedName : typed };
}

/**
 * The name for an editor whose Name field holds `typed`: the suggestion from
 * the current fields while it is blank, made unique against `taken` (keys
 * from {@link takenNameSet}).
 */
export function useDerivedName(
  typed: string,
  suggestion: string | undefined,
  taken: ReadonlySet<string>
): DerivedName {
  const suggestedName = useMemo(
    () => derivedName("", suggestion, taken).suggestedName,
    [suggestion, taken]
  );
  const nameIsDerived = typed.trim() === "";
  return { suggestedName, nameIsDerived, name: nameIsDerived ? suggestedName : typed };
}

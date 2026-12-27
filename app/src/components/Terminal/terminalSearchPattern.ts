/**
 * Pattern helpers for the terminal search bar (#6527).
 *
 * `@xterm/addon-search` builds `RegExp(term, caseSensitive ? "g" : "gi")` with no
 * try/catch, so an incomplete pattern typed in regex mode (`(`, `[`, a trailing
 * `\`) throws a `SyntaxError` out of `findNext` / `findPrevious`. Callers validate
 * with {@link isValidSearchPattern} before handing a term to the addon.
 */

/** The subset of the addon's search options that decides how a term is parsed. */
export interface SearchPatternOptions {
  regex?: boolean;
  caseSensitive?: boolean;
}

/**
 * Whether the addon can search for `query` with `options` without throwing.
 * Plain-text searches are always valid; regex searches are compiled with the
 * exact flags the addon uses.
 */
export function isValidSearchPattern(query: string, options?: SearchPatternOptions): boolean {
  if (!options?.regex) return true;
  try {
    new RegExp(query, options.caseSensitive ? "g" : "gi");
    return true;
  } catch {
    return false;
  }
}

/** Escape `text` so it matches literally when used as a regular expression. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * How many matches find-in-terminal counts and highlights (#9457). The addon
 * stops collecting at its `highlightLimit` (1,000 by default) and reports that
 * as the total, so the count says "5,000+" once a search reaches the limit.
 */
export const TERMINAL_SEARCH_MATCH_LIMIT = 5000;

/**
 * The addon's `highlightLimit`: one past {@link TERMINAL_SEARCH_MATCH_LIMIT},
 * so exactly 5,000 matches reads "5,000" and only more reads "5,000+".
 */
export const TERMINAL_SEARCH_HIGHLIGHT_LIMIT = TERMINAL_SEARCH_MATCH_LIMIT + 1;

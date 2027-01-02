import { t, tf } from "@/i18n/catalog";
import type { MatchRange } from "@/utils/textHighlight";
import { formatCount } from "@/utils/formatters";

export type { MatchRange } from "@/utils/textHighlight";

/**
 * The one search highlight (#6840, #8570): why a row matched a search and how
 * many matched, the same in every search. Connections, Remote agents and every
 * other sidebar view use it, and so can any other list that shows a search's
 * hits (the Log Viewer, #8574). It knows nothing of rows or lists: it takes
 * plain text.
 */

/** Fold one character the way match-sorter compares: no diacritics, lower case. */
function foldChar(ch: string): string {
  return ch.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * Where `query` occurs in `text` (#6840), compared the way the shared search
 * compares (`textFieldsMatchQuery`: case- and diacritic-insensitive), as
 * offsets into the original `text`; `null` when it does not occur or the
 * query is empty.
 */
export function findMatchRange(text: string, query: string): MatchRange | null {
  const folded = Array.from(query.trim()).map(foldChar).join("");
  if (!folded || !text) return null;
  let haystack = "";
  // For each folded UTF-16 unit: the source character's start and end offsets.
  const starts: number[] = [];
  const ends: number[] = [];
  let offset = 0;
  for (const ch of text) {
    const f = foldChar(ch);
    for (let i = 0; i < f.length; i++) {
      starts.push(offset);
      ends.push(offset + ch.length);
    }
    haystack += f;
    offset += ch.length;
  }
  const at = haystack.indexOf(folded);
  if (at < 0) return null;
  return { start: starts[at], end: ends[at + folded.length - 1] };
}

/**
 * The one search wording (#8578, docs/design-system.md ▸ "Search wording"):
 * every search field, no-results line and count in the app says it the same
 * way, from these helpers and their catalog keys. `searchWordingGuard.test.ts`
 * rejects a hand-written placeholder or no-results line elsewhere.
 */

/** `"Search <things>"`: every search field's placeholder and label (#8578). */
export function searchPlaceholder(things: string): string {
  return tf("sidebar.search.placeholder", { things });
}

/**
 * `No <things> match “<query>”.`: every search's no-results line (#8578), as
 * plain text. `SidebarNoResults` renders the same words with the query cut in
 * its middle when it does not fit.
 */
export function noResultsLabel(things: string, query: string): string {
  return `${tf("sidebar.noResults", { things })} ${tf("sidebar.noResults.query", {
    query: query.trim(),
  })}`;
}

/**
 * `Try fewer or other words.`: the hint under a search that found nothing
 * (#9223), the same in Settings and the command palette.
 */
export function noResultsHint(): string {
  return t("search.noResults.hint");
}

/**
 * The hint under a search that names a host it has not saved (#10100): not
 * "try fewer words", but what its Connect and Save buttons do.
 */
export function hostQueryNoResultsHint(): string {
  return t("search.noResults.hostHint");
}

/** `"1 match"`, `"3 matches"`, `"No matches"`: every search's count (#6840). */
export function matchCountLabel(count: number): string {
  if (count === 0) return t("search.count.none");
  return count === 1 ? t("search.count.one") : tf("search.count", { count: formatCount(count) });
}

/**
 * A count that stopped at `limit` and may go on (#9457): `"5,000+ matches"`,
 * so a capped search never passes its cap off as the total.
 */
export function matchCountAtLeastLabel(limit: number): string {
  return tf("search.count.atLeast", { count: formatCount(limit) });
}

/**
 * A find bar's place among its matches (#8578): `"2 of 7"` (1-based), the
 * way the editor's find says it; {@link matchCountLabel} at zero.
 */
export function matchPositionLabel(index: number, count: number): string {
  if (count === 0) return matchCountLabel(0);
  return tf("search.position", { index: formatCount(index), count: formatCount(count) });
}

/** {@link matchPositionLabel} for a count capped at `limit` (#9457): `"2 of 5,000+"`. */
export function matchPositionAtLeastLabel(index: number, limit: number): string {
  return tf("search.position.atLeast", { index: formatCount(index), count: formatCount(limit) });
}

/**
 * The count beside a search field (#8570): {@link matchCountLabel} while
 * something is searched, `null` while nothing is (the field then shows none).
 */
export function searchCountLabel(query: string, count: number): string | null {
  return query.trim() === "" ? null : matchCountLabel(count);
}

/** A text that is not the row's name, with the part the search matched. */
export interface SearchHitLine {
  /** The whole text (a description, a host, a serial port path, a tag). */
  text: string;
  /** The part of it the search matched. */
  match: MatchRange;
}

/** Why a row matched a search (#8570). */
export interface SearchHit {
  /** The part of the row's name the search matched; `null` when not the name. */
  nameMatch: MatchRange | null;
  /**
   * When the name did not match: the first other text that did, which the row
   * shows under its name while the search runs, so the hit is understandable
   * (Recent sessions "e" lists `/dev/ttyUSB0` because of its `serial` type).
   * `null` when the name matched or nothing did.
   */
  line: SearchHitLine | null;
}

/** No search, or a row that did not match: nothing to highlight. */
export const NO_SEARCH_HIT: SearchHit = Object.freeze({ nameMatch: null, line: null });

/**
 * Why a row matched `query` (#8570). `fields` are the texts the search looks
 * at, the row's name first (the order a `ListFilterFields` lists them in);
 * empty and missing ones are skipped. The name's match is highlighted in the
 * name; a row matched only on another text shows that text, with its match.
 */
export function searchHit(
  fields: ReadonlyArray<string | null | undefined>,
  query: string
): SearchHit {
  if (query.trim() === "" || fields.length === 0) return NO_SEARCH_HIT;
  const [name, ...others] = fields;
  const nameMatch = name ? findMatchRange(name, query) : null;
  if (nameMatch) return { nameMatch, line: null };
  for (const text of others) {
    if (!text) continue;
    const match = findMatchRange(text, query);
    if (match) return { nameMatch: null, line: { text, match } };
  }
  return NO_SEARCH_HIT;
}

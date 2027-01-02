/**
 * Whether the command palette would list anything for a query (#10101), for a
 * surface that sends its search on to the palette: Settings' no-results state
 * offers "Search the command palette for …" only when this holds, so it never
 * leads to a palette that says "No results match" a second time. The other
 * way round is `useSettingsSearchFinds` (#9223).
 */
import { useMemo } from "react";
import { usePaletteEntries } from "./usePaletteEntries";
import { searchSections } from "./paletteRanking";

/**
 * Whether the palette's root search for `query` lists a row: its own entries
 * and its own ranking, the calls the open palette makes, so the two cannot
 * drift apart. `false` for an empty query and while `enabled` is off.
 */
export function usePaletteSearchFinds(query: string, enabled: boolean): boolean {
  const { entries } = usePaletteEntries("root", false);
  return useMemo(
    () => enabled && query.trim() !== "" && searchSections(entries, query).length > 0,
    [enabled, entries, query]
  );
}

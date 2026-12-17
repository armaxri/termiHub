import { useEffect, useMemo, useState } from "react";
import { useAppStore } from "@/store/appStore";
import { paletteRecents } from "./paletteRecents";
import { emptyQuerySections, searchSections } from "./paletteRanking";
import type { PaletteEntry, PaletteMode, PaletteSection } from "./paletteEntry";

/** The palette's search, sub-picker and recent picks. */
interface PaletteQuery {
  query: string;
  setQuery: (query: string) => void;
  mode: PaletteMode;
  setMode: (mode: PaletteMode) => void;
  /** What was picked lately (#6478), read each time the palette opens. */
  recentKeys: readonly string[];
}

/**
 * The palette's search and sub-picker, reset each time it opens; "Go to tab…"
 * opens it on the open tabs (#7930).
 */
export function usePaletteQuery(open: boolean): PaletteQuery {
  const startPicker = useAppStore((s) => s.commandPalettePicker);
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<PaletteMode>("root");
  // What was picked lately (#6478), kept in settings and shared by every window
  // (#6676); read each time the palette opens.
  const [recentKeys, setRecentKeys] = useState<readonly string[]>(paletteRecents);

  // Reset the query (and, via the nav hook's reset key, the selection) each
  // time the palette opens.
  useEffect(() => {
    if (open) {
      setQuery("");
      setMode(startPicker ?? "root");
      setRecentKeys(paletteRecents());
    }
  }, [open, startPicker]);

  return { query, setQuery, mode, setMode, recentKeys };
}

/**
 * Ranked results. An empty root query lists every entry in labelled parts,
 * what was picked lately first (#6478); a sub-picker lists its own in order.
 */
export function usePaletteSections(
  entries: PaletteEntry[],
  { query, mode, recentKeys }: Pick<PaletteQuery, "query" | "mode" | "recentKeys">
): { sections: PaletteSection[]; results: PaletteEntry[] } {
  const sections = useMemo<PaletteSection[]>(() => {
    if (query.trim() !== "") return searchSections(entries, query);
    if (mode !== "root") return [{ id: "results", label: null, entries }];
    return emptyQuerySections(entries, recentKeys);
  }, [entries, query, mode, recentKeys]);
  const results = useMemo(() => sections.flatMap((section) => section.entries), [sections]);
  return { sections, results };
}

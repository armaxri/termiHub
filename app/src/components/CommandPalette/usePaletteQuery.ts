import { useCallback, useEffect, useMemo, useState } from "react";
import { useAppStore } from "@/store/appStore";
import { paletteRecents, subscribePaletteRecents } from "./paletteRecents";
import { emptyQuerySections, searchSections } from "./paletteRanking";
import type { PaletteEntry, PaletteMode, PaletteSection } from "./paletteEntry";
import type { ServiceActionsOf } from "./paletteServiceEntries";

/** The palette's search, sub-picker and recent picks. */
interface PaletteQuery {
  query: string;
  setQuery: (query: string) => void;
  mode: PaletteMode;
  setMode: (mode: PaletteMode) => void;
  /**
   * Whether Esc goes back to the root list (#8733): in a sub-picker entered
   * from it. Esc closes a palette that opened on its picker ("Go to tab…").
   */
  escapeGoesBack: boolean;
  /** Back to the root list, with a fresh query. */
  goBack: () => void;
  /** The service whose other actions "Service actions" lists (#10108). */
  serviceActionsOf: ServiceActionsOf | null;
  /** List a service's other actions, from Alt+Enter on its row (#10108). */
  openServiceActions: (of: ServiceActionsOf) => void;
  /**
   * What was picked lately (#6478), read each time the palette opens and
   * after a row is removed or the list cleared (#9780).
   */
  recentKeys: readonly string[];
}

/**
 * The palette's search and sub-picker, reset each time it opens; "Go to tab…"
 * opens it on the open tabs (#7930), and Settings opens it with its search
 * typed in (#9223).
 */
export function usePaletteQuery(open: boolean): PaletteQuery {
  const startPicker = useAppStore((s) => s.commandPalettePicker);
  const [query, setQuery] = useState("");
  const [mode, setPickerMode] = useState<PaletteMode>("root");
  // Whether the root list was shown since the palette opened (#8733).
  const [rootShown, setRootShown] = useState(true);
  const setMode = useCallback((next: PaletteMode) => {
    if (next === "root") setRootShown(true);
    setPickerMode(next);
  }, []);
  const goBack = useCallback(() => {
    setMode("root");
    setQuery("");
  }, [setMode]);
  const [serviceActionsOf, setServiceActionsOf] = useState<ServiceActionsOf | null>(null);
  const openServiceActions = useCallback(
    (of: ServiceActionsOf) => {
      setServiceActionsOf(of);
      setMode("service-actions");
      setQuery("");
    },
    [setMode]
  );
  // What was picked lately (#6478), kept in settings and shared by every window
  // (#6676); read each time the palette opens.
  const [recentKeys, setRecentKeys] = useState<readonly string[]>(paletteRecents);

  // Reset the query (and, via the nav hook's reset key, the selection) each
  // time the palette opens; a search handed over from elsewhere (Settings'
  // "Open the command palette", #9223) is filled in once instead.
  useEffect(() => {
    if (open) {
      const pending = useAppStore.getState().pendingPaletteQuery;
      if (pending !== null) useAppStore.setState({ pendingPaletteQuery: null });
      setQuery(pending ?? "");
      setPickerMode(startPicker ?? "root");
      setRootShown(startPicker === null);
      setRecentKeys(paletteRecents());
    }
  }, [open, startPicker]);

  // A remove, a clear or an Undo (#9780) is listed at once, the palette open.
  useEffect(() => subscribePaletteRecents(() => setRecentKeys(paletteRecents())), []);

  const escapeGoesBack = mode !== "root" && rootShown;
  return {
    query,
    setQuery,
    mode,
    setMode,
    escapeGoesBack,
    goBack,
    serviceActionsOf,
    openServiceActions,
    recentKeys,
  };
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

import { useCallback } from "react";
import { useAppStore } from "@/store/appStore";
import { useHostQueryActions } from "@/hooks/useQuickConnect";
import { useSettingsSearchFinds } from "@/components/Settings/useSettingsSearchFinds";
import type { PaletteMode } from "./paletteEntry";

/** The ways on when a search finds nothing. */
export interface PaletteFallbacks {
  /**
   * A root search that Settings would answer (#6675, #9223): its search lists
   * a setting, a shortcut or a key the palette did not. Never offered when
   * Settings would only say "No settings or shortcuts match" again.
   */
  offerSettingsSearch: boolean;
  /**
   * The search reads as a host: offer Connect to it, then Save as new
   * connection, as the Connections search does (#6685, #10100).
   */
  offerHostQuery: boolean;
  /** A root search that is not a host: offer a blank new connection (#9223). */
  offerBlankConnection: boolean;
  /** Close the palette and search Settings for what was typed. */
  searchSettings: () => void;
  /** Close the palette and connect to the host once, unsaved (#10100). */
  connectToHost: () => void;
  /** Close the palette and open the editor filled in with the host. */
  saveHostAsNew: () => void;
  /** Close the palette and open a blank connection editor. */
  blankConnection: () => void;
  /**
   * The first way on, the one Enter takes (#9223): Connect to a host (#10100),
   * else the Settings search, else a blank new connection; `null` when there
   * is none (a sub-picker), so Enter never leads to a page that finds nothing.
   */
  firstOffer: (() => void) | null;
}

/** What a search that finds nothing offers instead (#6675, #6685, #9223). */
export function usePaletteFallbacks(mode: PaletteMode, query: string): PaletteFallbacks {
  const setOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const rootSearch = mode === "root" && query.trim() !== "";

  // Offer the Settings search only when it finds something (#9223): it uses
  // the palette's own index, so mostly it would say "nothing" a second time.
  const offerSettingsSearch = useSettingsSearchFinds(query, rootSearch);
  const searchSettingsFor = useCallback(() => {
    setOpen(false);
    openSettingsTab({ search: query.trim() });
  }, [openSettingsTab, query, setOpen]);

  // Nothing matches and the search reads as a host: Connect to it, or save it
  // with the editor filled in (#6685, #10100). The same host reading and the
  // same actions as the Connections search's (#8467).
  const { hostQuery, connect, saveAsNew } = useHostQueryActions(rootSearch ? query : "");
  const connectToHost = useCallback(() => {
    if (!hostQuery) return;
    setOpen(false);
    connect();
  }, [connect, hostQuery, setOpen]);
  const saveHostAsNew = useCallback(() => {
    if (!hostQuery) return;
    setOpen(false);
    saveAsNew();
  }, [hostQuery, saveAsNew, setOpen]);
  const offerHostQuery = hostQuery !== null;

  // Any other root search: a blank new connection, a real way on (#9223).
  const blankConnection = useCallback(() => {
    setOpen(false);
    openConnectionEditorTab("new");
  }, [openConnectionEditorTab, setOpen]);
  const offerBlankConnection = rootSearch && !offerHostQuery;

  const firstOffer = offerHostQuery
    ? connectToHost
    : offerSettingsSearch
      ? searchSettingsFor
      : offerBlankConnection
        ? blankConnection
        : null;

  return {
    offerSettingsSearch,
    offerHostQuery,
    offerBlankConnection,
    searchSettings: searchSettingsFor,
    connectToHost,
    saveHostAsNew,
    blankConnection,
    firstOffer,
  };
}

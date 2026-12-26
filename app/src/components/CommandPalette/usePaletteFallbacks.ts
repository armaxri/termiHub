import { useCallback, useMemo } from "react";
import { useAppStore } from "@/store/appStore";
import { useHostQueryActions } from "@/hooks/useQuickConnect";
import { useExperimentalFeatures } from "@/hooks/useExperimentalFeatures";
import { isChangedFilterQuery, searchSettings } from "@/components/Settings/settingsRegistry";
import { searchShortcutActions } from "@/components/Settings/shortcutSearch";
import { isKeyQuery } from "@/components/KeyboardShortcuts/shortcutSearch";
import type { PaletteMode } from "./paletteEntry";

/** The ways on when a search finds nothing. */
export interface PaletteFallbacks {
  /**
   * A root search that Settings would answer (#6675, #9223): its search lists
   * a setting, a shortcut or a key the palette did not. Never offered when
   * Settings would only say "No settings or shortcuts match" again.
   */
  offerSettingsSearch: boolean;
  /** The search reads as a host: offer a new connection to it (#6685). */
  offerNewConnection: boolean;
  /** A root search that is not a host: offer a blank new connection (#9223). */
  offerBlankConnection: boolean;
  /** Close the palette and search Settings for what was typed. */
  searchSettings: () => void;
  /** Close the palette and open the editor filled in with the host. */
  newConnection: () => void;
  /** Close the palette and open a blank connection editor. */
  blankConnection: () => void;
  /**
   * The first way on, the one Enter takes (#9223): a new connection to a host,
   * else the Settings search, else a blank new connection; `null` when there
   * is none (a sub-picker), so Enter never leads to a page that finds nothing.
   */
  firstOffer: (() => void) | null;
}

/**
 * Whether the Settings search for `query` lists anything (#9223). The palette
 * already searches every setting, so when it found nothing this is what
 * Settings finds that it did not: a shortcut by a name no command has, a key
 * ("ctrl+k", offered on the Keyboard page) or the "changed" filter. The same
 * calls Settings' own search makes, so the two cannot drift apart.
 */
export function settingsSearchFindsSomething(
  query: string,
  { experimental = false }: { experimental?: boolean } = {}
): boolean {
  if (query.trim() === "") return false;
  if (isChangedFilterQuery(query) || isKeyQuery(query)) return true;
  return (
    searchSettings(query, { experimental }).length > 0 ||
    searchShortcutActions(query, { experimental }).length > 0
  );
}

/** What a search that finds nothing offers instead (#6675, #6685, #9223). */
export function usePaletteFallbacks(mode: PaletteMode, query: string): PaletteFallbacks {
  const setOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const experimental = useExperimentalFeatures();
  const rootSearch = mode === "root" && query.trim() !== "";

  // Offer the Settings search only when it finds something (#9223): it uses
  // the palette's own index, so mostly it would say "nothing" a second time.
  const offerSettingsSearch = useMemo(
    () => rootSearch && settingsSearchFindsSomething(query, { experimental }),
    [rootSearch, query, experimental]
  );
  const searchSettingsFor = useCallback(() => {
    setOpen(false);
    openSettingsTab({ search: query.trim() });
  }, [openSettingsTab, query, setOpen]);

  // Nothing matches and the search reads as a host: offer a new connection to
  // it, with the editor filled in (#6685).
  // The same host reading as the Connections search's (#8467).
  const { hostQuery, saveAsNew } = useHostQueryActions(rootSearch ? query : "");
  const newConnection = useCallback(() => {
    if (!hostQuery) return;
    setOpen(false);
    saveAsNew();
  }, [hostQuery, saveAsNew, setOpen]);
  const offerNewConnection = hostQuery !== null;

  // Any other root search: a blank new connection, a real way on (#9223).
  const blankConnection = useCallback(() => {
    setOpen(false);
    openConnectionEditorTab("new");
  }, [openConnectionEditorTab, setOpen]);
  const offerBlankConnection = rootSearch && !offerNewConnection;

  const firstOffer = offerNewConnection
    ? newConnection
    : offerSettingsSearch
      ? searchSettingsFor
      : offerBlankConnection
        ? blankConnection
        : null;

  return {
    offerSettingsSearch,
    offerNewConnection,
    offerBlankConnection,
    searchSettings: searchSettingsFor,
    newConnection,
    blankConnection,
    firstOffer,
  };
}

import { useCallback } from "react";
import { useAppStore } from "@/store/appStore";
import { useHostQueryActions } from "@/hooks/useQuickConnect";
import type { PaletteMode } from "./paletteEntry";

/** The ways on when a search finds nothing. */
export interface PaletteFallbacks {
  /** A root search: offer to search Settings for it (#6675). */
  offerSettingsSearch: boolean;
  /** The search reads as a host: offer a new connection to it (#6685). */
  offerNewConnection: boolean;
  /** Close the palette and search Settings for what was typed. */
  searchSettings: () => void;
  /** Close the palette and open the editor filled in with the host. */
  newConnection: () => void;
}

/** What a search that finds nothing offers instead (#6675, #6685). */
export function usePaletteFallbacks(mode: PaletteMode, query: string): PaletteFallbacks {
  const setOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);

  // Nothing matches: offer the Settings search for what was typed (#6675).
  const searchSettings = useCallback(() => {
    setOpen(false);
    openSettingsTab({ search: query.trim() });
  }, [openSettingsTab, query, setOpen]);
  const offerSettingsSearch = mode === "root" && query.trim() !== "";

  // Nothing matches and the search reads as a host: offer a new connection to
  // it, with the editor filled in (#6685).
  // The same host reading as the Connections search's (#8467).
  const { hostQuery, saveAsNew } = useHostQueryActions(offerSettingsSearch ? query : "");
  const newConnection = useCallback(() => {
    if (!hostQuery) return;
    setOpen(false);
    saveAsNew();
  }, [hostQuery, saveAsNew, setOpen]);

  return {
    offerSettingsSearch,
    offerNewConnection: hostQuery !== null,
    searchSettings,
    newConnection,
  };
}

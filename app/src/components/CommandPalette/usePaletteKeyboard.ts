import { useCallback } from "react";
import { useComboboxListNav, type ComboboxListNav } from "@/hooks/useComboboxListNav";
import { isImeComposing } from "@/utils/imeComposition";
import {
  LIST_ID,
  opensAnotherSession,
  startIndexOf,
  type PaletteEntry,
  type PaletteMode,
} from "./paletteEntry";
import type { PaletteActivate } from "./PaletteOption";
import type { PaletteFallbacks } from "./usePaletteFallbacks";

/** What {@link usePaletteKeyboard} needs of the palette. */
interface PaletteKeyboardOptions {
  open: boolean;
  mode: PaletteMode;
  query: string;
  setMode: (mode: PaletteMode) => void;
  /** The listed entries, in list order. */
  results: readonly PaletteEntry[];
  activate: PaletteActivate;
  fallbacks: PaletteFallbacks;
}

/** The palette's list navigation and the search field's keys. */
interface PaletteKeyboard {
  nav: ComboboxListNav<PaletteEntry>;
  /** The search field's key handler; it wraps the navigation's. */
  handleInputKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
}

/**
 * The palette's keys: arrows, Home/End and Enter move and pick (via the shared
 * combobox navigation), Alt+Enter opens another session of an open connection
 * (#7930), Enter on no match takes the one way on (#6675, #6685), and
 * Backspace on an empty sub-picker query returns to the root list. The
 * highlight starts on the first hit where Enter does something (#8733).
 */
export function usePaletteKeyboard({
  open,
  mode,
  query,
  setMode,
  results,
  activate,
  fallbacks,
}: PaletteKeyboardOptions): PaletteKeyboard {
  // Backspace on an empty sub-picker query returns to the root list.
  const handleUnhandledKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key === "Backspace" && mode !== "root" && query === "") {
        event.preventDefault();
        setMode("root");
      }
    },
    [mode, query, setMode]
  );

  const nav = useComboboxListNav({
    items: results,
    onSelect: activate,
    // Opening the palette, switching sub-picker and a new query each re-target
    // the top hit. `open` and `mode` never contain ":", so the key is unambiguous.
    resetKey: `${open}:${mode}:${query}`,
    // Not on a row where Enter does nothing, while a later one does (#8733).
    startIndex: startIndexOf(results),
    listId: LIST_ID,
    homeEnd: true,
    onUnhandledKeyDown: handleUnhandledKeyDown,
  });

  // Enter with no match takes the one way on: search Settings (#6675).
  const { onKeyDown: navKeyDown } = nav.inputProps;
  const { activeItem } = nav;
  const { offerSettingsSearch, offerNewConnection, newConnection, searchSettings } = fallbacks;
  const handleInputKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      // Alt+Enter on a connection that is open opens another session (#7930),
      // on a workspace opens it in a new window (#9152).
      if (
        event.key === "Enter" &&
        event.altKey &&
        !isImeComposing(event) &&
        opensAnotherSession(activeItem)
      ) {
        event.preventDefault();
        activate(activeItem, { newSession: true });
        return;
      }
      if (
        event.key === "Enter" &&
        !isImeComposing(event) &&
        results.length === 0 &&
        offerSettingsSearch
      ) {
        event.preventDefault();
        if (offerNewConnection) newConnection();
        else searchSettings();
        return;
      }
      navKeyDown(event);
    },
    [
      navKeyDown,
      activeItem,
      activate,
      results.length,
      offerSettingsSearch,
      searchSettings,
      offerNewConnection,
      newConnection,
    ]
  );
  return { nav, handleInputKeyDown };
}

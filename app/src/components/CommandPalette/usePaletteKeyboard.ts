import { useCallback } from "react";
import { useComboboxListNav, type ComboboxListNav } from "@/hooks/useComboboxListNav";
import { isImeComposing } from "@/utils/imeComposition";
import { isContextMenuShortcut, openContextMenuFromKeyboard } from "@/utils/contextMenuKey";
import {
  LIST_ID,
  hasAltAction,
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
  /**
   * The "Recent" rows' keys (#9780): Delete removes the highlighted one and
   * Shift+F10 opens its menu.
   */
  recentRows?: { keys: ReadonlySet<string>; remove: (entry: PaletteEntry) => void };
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
 * (#7930, #9224) or lists a service's other actions (#10108) and does nothing on a row without a second action, Enter on
 * no match takes the first way on (#6685, #9223), Delete removes the
 * highlighted "Recent" row and Shift+F10 opens its menu (#9780), and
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
  recentRows,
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

  // Alt+Enter opens another session of an open connection (#7930, #9224), a
  // workspace in a new window (#9152) or a service's other actions (#10108);
  // on any other row it does nothing.
  const handleAltEnter = useCallback(
    (entry: PaletteEntry) => {
      if (hasAltAction(entry, mode)) activate(entry, { newSession: true });
    },
    [activate, mode]
  );

  const nav = useComboboxListNav({
    items: results,
    onSelect: activate,
    onAltEnter: handleAltEnter,
    // Opening the palette, switching sub-picker and a new query each re-target
    // the top hit. `open` and `mode` never contain ":", so the key is unambiguous.
    resetKey: `${open}:${mode}:${query}`,
    // Not on a row where Enter does nothing, while a later one does (#8733).
    startIndex: startIndexOf(results),
    listId: LIST_ID,
    homeEnd: true,
    onUnhandledKeyDown: handleUnhandledKeyDown,
  });

  // Enter with no match takes the first way on, or does nothing (#9223).
  const { onKeyDown: navKeyDown } = nav.inputProps;
  const { firstOffer } = fallbacks;
  const { activeItem } = nav;
  const handleInputKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter" && !isImeComposing(event) && results.length === 0) {
        event.preventDefault();
        firstOffer?.();
        return;
      }
      if (activeItem && recentRows?.keys.has(activeItem.key) && recentRowKey(event)) {
        if (event.key === "Delete") recentRows.remove(activeItem);
        else openActiveRowMenu(event.currentTarget);
        return;
      }
      navKeyDown(event);
    },
    [navKeyDown, results.length, firstOffer, activeItem, recentRows]
  );
  return { nav, handleInputKeyDown };
}

/**
 * Whether a key on the search field acts on the highlighted "Recent" row
 * (#9780): a plain Delete with nothing typed (Recent is listed only then, and
 * there is nothing to delete), or Shift+F10 / the Menu key. Consumes it.
 */
function recentRowKey(event: React.KeyboardEvent<HTMLInputElement>): boolean {
  const plainDelete =
    event.key === "Delete" &&
    event.currentTarget.value === "" &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey;
  if (!plainDelete && !isContextMenuShortcut(event)) return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}

/** Open the highlighted row's menu: the option the field points at. */
function openActiveRowMenu(input: HTMLInputElement): void {
  const id = input.getAttribute("aria-activedescendant");
  const row = id ? document.getElementById(id) : null;
  if (row) openContextMenuFromKeyboard(row);
}

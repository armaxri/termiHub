import { StateCreator } from "zustand";

import type { AppState } from "../appStore";
import type { PaletteMode } from "@/components/CommandPalette/paletteEntry";

/** A sub-picker the palette can open on, from a key or another surface. */
export type PalettePicker = Exclude<PaletteMode, "root">;

/**
 * Command palette / overlay-views domain slice (extracted under #2077 via
 * #2300): the runtime-only (never persisted) open/closed flags for the
 * keyboard-shortcuts overlay, the Cmd/Ctrl+P command palette, and the
 * standalone overlay views (updates / about), plus the setters that drive them.
 * Extracted verbatim from the monolithic root store as a behavior-preserving
 * Zustand slice — every action still receives the shared `set`/`get` typed
 * against the full {@link AppState}, so the public store shape and behavior are
 * unchanged. Mirrors the SSH tunnel slice (#2077) and the embedded-server /
 * macros / plugins / session-history / zoom slices
 * (#2113/#2114/#2115/#2299/#2300).
 */

export interface CommandPaletteSlice {
  /** Whether the keyboard-shortcuts overlay is open (runtime-only). */
  shortcutsOverlayOpen: boolean;
  /** Open or close the keyboard-shortcuts overlay. */
  setShortcutsOverlayOpen: (open: boolean) => void;

  /** Whether the Cmd/Ctrl+P command palette is open (runtime-only). */
  commandPaletteOpen: boolean;
  /** Open (on its root list) or close the command palette. */
  setCommandPaletteOpen: (open: boolean) => void;
  /**
   * The sub-picker the palette opens on, `null` for the root list: "Go to
   * tab…" opens it on the open tabs (#7930).
   */
  commandPalettePicker: PalettePicker | null;
  /** Open the palette on its open tabs ("Go to tab…", #7930). */
  openGoToTab: () => void;
  /** Open the palette on the tab groups the active tab can move to (#9418). */
  openMoveTabToGroup: () => void;
  /** Open the palette on one of its sub-pickers, as a bound key does (#9478). */
  openCommandPalettePicker: (picker: PalettePicker) => void;
  /**
   * A search to fill in when the palette opens, read once and cleared by the
   * palette (#9223): Settings' "Open the command palette" carries its search
   * over, as the palette's "Search settings" carries its own the other way.
   */
  pendingPaletteQuery: string | null;
  /** Open the palette on its root list with `query` typed in (#9223). */
  openCommandPaletteWithQuery: (query: string) => void;

  /**
   * The active standalone overlay view, or null when none. Only About is one:
   * Updates lives in Settings ▸ Updates alone (#9373).
   */
  overlayView: "about" | null;
  /** Open a standalone overlay view. */
  openOverlayView: (view: "about") => void;
  /** Close the active standalone overlay view. */
  closeOverlayView: () => void;
}

export const createCommandPaletteSlice: StateCreator<AppState, [], [], CommandPaletteSlice> = (
  set
) => ({
  shortcutsOverlayOpen: false,
  setShortcutsOverlayOpen: (open) => set({ shortcutsOverlayOpen: open }),

  commandPaletteOpen: false,
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open, commandPalettePicker: null }),
  commandPalettePicker: null,
  openGoToTab: () => set({ commandPaletteOpen: true, commandPalettePicker: "tabs" }),
  openMoveTabToGroup: () =>
    set({ commandPaletteOpen: true, commandPalettePicker: "move-tab-to-group" }),
  openCommandPalettePicker: (picker) =>
    set({ commandPaletteOpen: true, commandPalettePicker: picker }),
  pendingPaletteQuery: null,
  openCommandPaletteWithQuery: (query) =>
    set({ commandPaletteOpen: true, commandPalettePicker: null, pendingPaletteQuery: query }),

  overlayView: null,
  openOverlayView: (view) => set({ overlayView: view }),
  closeOverlayView: () => set({ overlayView: null }),
});

import { StateCreator } from "zustand";

import type { AppState, SidebarView } from "../appStore";
import { type LayoutConfig, DEFAULT_LAYOUT, LAYOUT_PRESETS } from "@/types/connection";
import { cancelDebouncedWrite, debounceWrite } from "@/utils/debouncedWrites";

/**
 * UI-chrome / layout-config domain slice (appStore god-module
 * split via #2881): the sidebar state (`sidebarView` / `sidebarCollapsed` /
 * `sidebarWidth` + setters), the persisted `layoutConfig` (activity-bar
 * visibility, sidebar position, status-bar etc.) with its update / preset /
 * activity-bar-toggle actions, and the runtime-only customize-layout dialog flag.
 * Every layout write shares one 300 ms debounced write (`debouncedWrites`, flushed
 * when the window closes) that sets only the `layout` field on the document the
 * backend saved last, through `updateSettingsWith` (#7143), so a waiting write
 * never puts back a setting another window saved meanwhile. Extracted verbatim from the monolithic root store as a
 * behavior-preserving Zustand slice — every action still receives the shared
 * `set`/`get` typed against the full {@link AppState}, so the public store shape
 * and behavior are unchanged. `loadFromBackend` (a cross-domain hydrator) still
 * seeds `layoutConfig` / `sidebarView` / `sidebarCollapsed` from the persisted
 * settings in the root store. Mirrors the settings / update-checker / zoom slices.
 */
export interface UiChromeSlice {
  // Sidebar
  sidebarView: SidebarView;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  setSidebarView: (view: SidebarView) => void;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number) => void;
  /**
   * The Transfers list's height the user dragged to (#10046), in layout px;
   * `null` keeps the default. Runtime only, per window like `sidebarWidth`:
   * it survives the panel being minimized and reopened.
   */
  transferPanelHeight: number | null;
  setTransferPanelHeight: (height: number | null) => void;
  /**
   * The window is too narrow for the sidebar beside the terminal (#8770),
   * derived from the window width by `useSidebarResize`. Runtime only: while it
   * holds, the sidebar is not drawn in the row, and `setSidebarView` /
   * `toggleSidebar` open and close {@link sidebarDrawerOpen} instead of writing
   * `sidebarCollapsed`, so the user's layout comes back when the window grows.
   */
  sidebarNarrow: boolean;
  /** In a narrow window, the sidebar shows as a drawer over the terminal (#8770). */
  sidebarDrawerOpen: boolean;
  /** Set by `useSidebarResize` as the window crosses the narrow width; closes the drawer. */
  setSidebarNarrow: (narrow: boolean) => void;
  /** Close the narrow window's sidebar drawer (Escape, a click outside it). */
  closeSidebarDrawer: () => void;

  // Layout
  layoutConfig: LayoutConfig;
  layoutDialogOpen: boolean;
  setLayoutDialogOpen: (open: boolean) => void;
  updateLayoutConfig: (partial: Partial<LayoutConfig>) => void;
  applyLayoutPreset: (preset: "default" | "focus" | "zen") => void;
  toggleActivityBarView: (view: SidebarView) => void;
  /**
   * "Reset all settings" applied live (#7138): the default layout and the
   * startup sidebar state, and a layout write that still waits is dropped, so
   * the old layout is not written back. Writes nothing itself: the reset
   * document has no layout, so the default applies on disk too.
   */
  resetLayoutToDefaults: () => void;
  /**
   * Undo of "Reset all settings" applied live (#9433): put `layout` back and
   * drop a layout write that still waits. Writes nothing itself: the Undo puts
   * the layout back into the settings document in the same edit.
   */
  restoreLayout: (layout: LayoutConfig) => void;
}

/** The debounced-write key of the layout. */
const LAYOUT_WRITE = "layout";

/**
 * Write the layout in a moment; a newer one replaces it (#6094). Only the
 * `layout` field is written, onto the document the backend saved last, after
 * this window's saves in flight (#7143): another window may have saved a newer
 * document (another setting, or "Reset all settings") while this write waited.
 */
function persistLayout(get: () => AppState, layout: LayoutConfig): void {
  debounceWrite(LAYOUT_WRITE, 300, () =>
    get().updateSettingsWith((latest) => ({ ...latest, layout }), { base: "saved" })
  );
}

/**
 * Whether the sidebar shows (#8770): in a narrow window while its drawer is
 * open, otherwise while it is not collapsed.
 */
export function sidebarShown(
  s: Pick<UiChromeSlice, "sidebarNarrow" | "sidebarDrawerOpen" | "sidebarCollapsed">
): boolean {
  return s.sidebarNarrow ? s.sidebarDrawerOpen : !s.sidebarCollapsed;
}

/** The sidebar's width before the user sizes it, in layout px (#10068). */
export const DEFAULT_SIDEBAR_WIDTH = 260;

export const createUiChromeSlice: StateCreator<AppState, [], [], UiChromeSlice> = (set, get) => ({
  // Sidebar
  sidebarView: "connections",
  sidebarCollapsed: false,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  setSidebarView: (view) => {
    const before = get();
    if (before.sidebarNarrow) {
      // The drawer opens the view, or closes when it already shows it; the
      // user's collapsed state is left as it is (#8770).
      set({
        sidebarView: view,
        sidebarDrawerOpen: !(before.sidebarDrawerOpen && before.sidebarView === view),
      });
      if (before.sidebarView !== view) before.updateLayoutConfig({ sidebarView: view });
      return;
    }
    set((state) => ({
      sidebarView: view,
      sidebarCollapsed: state.sidebarView === view && !state.sidebarCollapsed ? true : false,
    }));
    const { sidebarCollapsed, updateLayoutConfig } = get();
    updateLayoutConfig({ sidebarView: view, sidebarCollapsed });
  },
  toggleSidebar: () => {
    if (get().sidebarNarrow) {
      set((state) => ({ sidebarDrawerOpen: !state.sidebarDrawerOpen }));
      return;
    }
    set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed }));
    const { sidebarView, sidebarCollapsed, updateLayoutConfig } = get();
    updateLayoutConfig({ sidebarView, sidebarCollapsed });
  },
  setSidebarWidth: (width) => set({ sidebarWidth: width }),
  transferPanelHeight: null,
  setTransferPanelHeight: (height) => set({ transferPanelHeight: height }),
  sidebarNarrow: false,
  sidebarDrawerOpen: false,
  setSidebarNarrow: (narrow) => {
    if (get().sidebarNarrow !== narrow) set({ sidebarNarrow: narrow, sidebarDrawerOpen: false });
  },
  closeSidebarDrawer: () => {
    if (get().sidebarDrawerOpen) set({ sidebarDrawerOpen: false });
  },

  // Layout
  layoutConfig: DEFAULT_LAYOUT,
  layoutDialogOpen: false,

  setLayoutDialogOpen: (open) => set({ layoutDialogOpen: open }),

  updateLayoutConfig: (partial) => {
    const updated = { ...get().layoutConfig, ...partial };
    set({ layoutConfig: updated });
    persistLayout(get, updated);
  },

  applyLayoutPreset: (preset) => {
    const config = LAYOUT_PRESETS[preset];
    if (!config) return;
    set({ layoutConfig: config });
    persistLayout(get, config);
  },

  toggleActivityBarView: (view) => {
    const REQUIRED_VIEWS: SidebarView[] = ["connections"];
    if (REQUIRED_VIEWS.includes(view)) return;
    const { layoutConfig, sidebarView, sidebarCollapsed } = get();
    const hidden = layoutConfig.hiddenActivityBarViews ?? [];
    const isCurrentlyHidden = hidden.includes(view);
    const updatedHidden = isCurrentlyHidden ? hidden.filter((v) => v !== view) : [...hidden, view];
    const updated = { ...layoutConfig, hiddenActivityBarViews: updatedHidden };
    // If hiding the currently active view, collapse the sidebar
    const shouldCollapse = !isCurrentlyHidden && sidebarView === view && !sidebarCollapsed;
    set({
      layoutConfig: updated,
      ...(shouldCollapse ? { sidebarCollapsed: true } : {}),
      // A drawer showing the view it hides closes too (#8770).
      ...(!isCurrentlyHidden && sidebarView === view ? { sidebarDrawerOpen: false } : {}),
    });
    persistLayout(get, updated);
  },

  resetLayoutToDefaults: () => {
    cancelDebouncedWrite(LAYOUT_WRITE);
    // The same state startup gives a document without a layout (#5010).
    set({
      layoutConfig: DEFAULT_LAYOUT,
      sidebarView: "connections",
      sidebarCollapsed: false,
      sidebarDrawerOpen: false,
    });
  },

  restoreLayout: (layout) => {
    cancelDebouncedWrite(LAYOUT_WRITE);
    set({ layoutConfig: layout });
  },
});

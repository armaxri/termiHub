import { StateCreator } from "zustand";

import type { AppState } from "../appStore";
import { omitKey } from "../layoutHelpers";
import type { LineEnding, TerminalOptions } from "@/types/terminal";

/**
 * Per-tab runtime state slice (ARCH-001/FES-011, appStore god-module split via
 * #2881): the runtime-only per-tab maps keyed by tab id — the tracked working
 * directory (`tabCwds`), horizontal scrolling, per-connection terminal options and
 * tab color — plus their setters.
 *
 * Extracted verbatim from the monolithic root store as a behavior-preserving
 * Zustand slice — every setter still receives the shared `set` typed against the
 * full {@link AppState}, so the public store shape and behavior are unchanged. The
 * tab-open seeding of these maps and their close-tab cleanup stay in the root store
 * (tabs/layout domain), as does `renameTab`, which patches the layout-owned
 * `tabContent` map (#2562).
 */
export interface TabRuntimeSlice {
  // Per-tab CWD tracking
  tabCwds: Record<string, string>;
  setTabCwd: (tabId: string, cwd: string) => void;

  // Per-tab horizontal scrolling
  tabHorizontalScrolling: Record<string, boolean>;
  setTabHorizontalScrolling: (tabId: string, enabled: boolean) => void;

  // Per-tab terminal options (per-connection overrides)
  tabTerminalOptions: Record<string, TerminalOptions>;
  /**
   * Switch one tab's line ending (#7110, the serial menu's "Line ending"),
   * over its connection's. The terminal pushes the change to the session.
   */
  setTabLineEnding: (tabId: string, lineEnding: LineEnding) => void;

  /**
   * Per-tab local echo of serial tabs (#7110): seeded from the connection's
   * `localEcho` when the terminal connects, switched from the serial menu.
   */
  tabLocalEcho: Record<string, boolean>;
  setTabLocalEcho: (tabId: string, on: boolean) => void;

  // Per-tab color
  tabColors: Record<string, string>;
  setTabColor: (tabId: string, color: string | null) => void;
}

export const createTabRuntimeSlice: StateCreator<AppState, [], [], TabRuntimeSlice> = (set) => ({
  // Per-tab CWD tracking
  tabCwds: {},
  setTabCwd: (tabId, cwd) => set((state) => ({ tabCwds: { ...state.tabCwds, [tabId]: cwd } })),

  // Per-tab horizontal scrolling
  tabHorizontalScrolling: {},
  setTabHorizontalScrolling: (tabId, enabled) =>
    set((state) => ({
      tabHorizontalScrolling: { ...state.tabHorizontalScrolling, [tabId]: enabled },
    })),

  // Per-tab terminal options
  tabTerminalOptions: {},
  setTabLineEnding: (tabId, lineEnding) =>
    set((state) => ({
      tabTerminalOptions: {
        ...state.tabTerminalOptions,
        [tabId]: { ...state.tabTerminalOptions[tabId], lineEnding },
      },
    })),

  // Per-tab local echo (#7110)
  tabLocalEcho: {},
  setTabLocalEcho: (tabId, on) =>
    set((state) => ({ tabLocalEcho: { ...state.tabLocalEcho, [tabId]: on } })),

  // Per-tab color
  tabColors: {},
  setTabColor: (tabId, color) =>
    set((state) => ({
      tabColors:
        color === null ? omitKey(state.tabColors, tabId) : { ...state.tabColors, [tabId]: color },
    })),
});

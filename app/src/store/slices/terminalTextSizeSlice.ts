import { StateCreator } from "zustand";

import type { AppState } from "../appStore";
import { omitKey } from "../layoutHelpers";

/**
 * Session-only terminal text size per tab (#6754). Cmd/Ctrl + = / - / 0 change
 * the focused terminal's text size here; nothing is saved, so a restart or a
 * new tab starts from the effective setting again. The stepping rules live in
 * `services/terminalTextSize.ts`; both maps are pruned with the tab
 * (`PER_TAB_STATE_KEYS`).
 */
export interface TerminalTextSizeSlice {
  /** Text size in px per tab id; absent = the tab follows its effective setting. */
  tabTextSize: Record<string, number>;
  /**
   * Counts the text size presses per tab, so the terminal shows the level on
   * every press, including a reset or a step against a limit that changes nothing.
   */
  tabTextSizeNotice: Record<string, number>;
  /** Set a tab's text size, or `null` to follow the effective setting again. */
  setTabTextSize: (tabId: string, size: number | null) => void;
}

export const createTerminalTextSizeSlice: StateCreator<AppState, [], [], TerminalTextSizeSlice> = (
  set
) => ({
  tabTextSize: {},
  tabTextSizeNotice: {},
  setTabTextSize: (tabId, size) =>
    set((state) => ({
      tabTextSize:
        size === null ? omitKey(state.tabTextSize, tabId) : { ...state.tabTextSize, [tabId]: size },
      tabTextSizeNotice: {
        ...state.tabTextSizeNotice,
        [tabId]: (state.tabTextSizeNotice[tabId] ?? 0) + 1,
      },
    })),
});

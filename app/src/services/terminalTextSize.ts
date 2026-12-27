import { useAppStore } from "@/store/appStore";
import { currentEffectiveSettings } from "@/services/workspaceSettings";
import { DEFAULT_FONT_SIZE } from "@/components/Terminal/terminalDefaults";
import { showUndoToast } from "@/utils/undoableDelete";

/**
 * Terminal text size shortcuts (#6754): Cmd/Ctrl + = / - / 0 step the focused
 * terminal's text size by 1 px for this session, or reset it to the effective
 * setting. The size lives per tab in the store (`tabTextSize`); the terminal
 * applies it and refits.
 */

/** Smallest terminal text size, as in Settings ▸ Appearance ▸ Font size. */
export const MIN_TERMINAL_TEXT_SIZE = 8;
/** Largest terminal text size, as in Settings ▸ Appearance ▸ Font size. */
export const MAX_TERMINAL_TEXT_SIZE = 32;

/** Which end of the text size range a size sits at (#9460). */
export type TerminalTextSizeLimit = "smallest" | "largest";

/** The end of the range `size` sits at, or `null` inside it (#9460). */
export function terminalTextSizeLimit(size: number): TerminalTextSizeLimit | null {
  if (size >= MAX_TERMINAL_TEXT_SIZE) return "largest";
  if (size <= MIN_TERMINAL_TEXT_SIZE) return "smallest";
  return null;
}

/**
 * The size a tab has without a shortcut override: its connection's font size,
 * else the effective (workspace-projected) setting, else the default.
 */
export function baseTerminalTextSize(tabId: string): number {
  const tabOpts = useAppStore.getState().tabTerminalOptions[tabId];
  return tabOpts?.fontSize ?? currentEffectiveSettings().fontSize ?? DEFAULT_FONT_SIZE;
}

/** The text size a tab shows now: its shortcut override, else its base size. */
export function effectiveTerminalTextSize(tabId: string): number {
  return useAppStore.getState().tabTextSize[tabId] ?? baseTerminalTextSize(tabId);
}

/**
 * Step a tab's text size by `delta` px within the Settings range. Landing on
 * the base size drops the override, so the tab follows the setting again.
 * Returns the limit the tab now sits at, or `null` (#9460); the terminal's
 * size chip says so ("Text 32 px · largest").
 */
export function stepTerminalTextSize(tabId: string, delta: number): TerminalTextSizeLimit | null {
  const base = baseTerminalTextSize(tabId);
  const next = Math.min(
    MAX_TERMINAL_TEXT_SIZE,
    Math.max(MIN_TERMINAL_TEXT_SIZE, effectiveTerminalTextSize(tabId) + delta)
  );
  useAppStore.getState().setTabTextSize(tabId, next === base ? null : next);
  return terminalTextSizeLimit(next);
}

/** Drop a tab's text size override so it follows the effective setting. */
export function resetTerminalTextSize(tabId: string): void {
  useAppStore.getState().setTabTextSize(tabId, null);
}

/**
 * Reset a tab's text size from a menu (#9033) and offer Undo: a toast that
 * puts the tab's own size back. The shortcut resets without one; the reset
 * there is the key the user just pressed.
 */
export function resetTerminalTextSizeWithUndo(tabId: string): void {
  const previous = useAppStore.getState().tabTextSize[tabId];
  if (previous == null) return;
  resetTerminalTextSize(tabId);
  showUndoToast(`Text size reset to ${baseTerminalTextSize(tabId)} px`, {
    testId: `text-size-reset-${tabId}`,
    onUndo: () => useAppStore.getState().setTabTextSize(tabId, previous),
  });
}

/** The text size items of a terminal tab's menus (#8835). */
export interface TerminalTextSizeMenuActions {
  onIncreaseTextSize: () => void;
  onDecreaseTextSize: () => void;
  /** Only while the tab has an override: there is nothing to reset otherwise. */
  onResetTextSize?: () => void;
  /** The tab's own size in px while it differs from the setting (#8978). */
  textSizeOverride?: number;
  /** The tab's size, while it sits at a limit (#9460): Bigger or Smaller is off. */
  textSizeAtLimit?: { limit: TerminalTextSizeLimit; size: number };
}

/**
 * The text size actions of a tab's menus (#8835), bound to that tab, which may
 * not be the focused one. `override` is the tab's `tabTextSize` entry.
 */
export function terminalTextSizeMenuActions(
  tabId: string,
  override: number | undefined
): TerminalTextSizeMenuActions {
  const size = override ?? baseTerminalTextSize(tabId);
  const limit = terminalTextSizeLimit(size);
  return {
    onIncreaseTextSize: () => stepTerminalTextSize(tabId, 1),
    onDecreaseTextSize: () => stepTerminalTextSize(tabId, -1),
    onResetTextSize: override != null ? () => resetTerminalTextSizeWithUndo(tabId) : undefined,
    textSizeOverride: override ?? undefined,
    textSizeAtLimit: limit ? { limit, size } : undefined,
  };
}

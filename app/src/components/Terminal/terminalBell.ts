/**
 * The bell (BEL) of the terminal the user is looking at (#8495).
 *
 * A tab that is not shown already marks its bell ({@link reportTabActivity} in
 * `tabActivity.ts`, #8360). This module adds what happens on top of that, from
 * the same `onBell` listener ({@link watchTabActivity}'s `onBell` hook):
 *
 * - The shown terminal's surface takes a brief wash of the bell mark's colour
 *   that fades out ({@link createBellFlash}, #9458). It is a tint, not a
 *   frame, so a ringing pane never looks like the active pane of a split
 *   (#7062). Under reduced motion the wash holds still for
 *   {@link BELL_FLASH_MS}, and a bell chip shows in the terminal's corner
 *   stack ({@link TerminalBellChip}); in forced colours the chip alone shows.
 *   A program that rings over and over flashes at most once per
 *   {@link BELL_FLASH_INTERVAL_MS}.
 * - In screen-reader mode the shown terminal's bell is announced politely
 *   ("Bell"), rate-limited per tab ({@link announceShownBell} in
 *   `tabActivity.ts`).
 * - When termiHub's window is not focused, the OS is asked for attention,
 *   informationally (the dock icon bounces once, the taskbar button flashes):
 *   {@link requestBellAttention}, at most once per
 *   {@link BELL_ATTENTION_INTERVAL_MS} for the whole window.
 *
 * Both follow Settings ▸ Terminal ▸ Bell (`terminalBell`): "visual" (the
 * default) or "off". The background tab's bell mark is always on.
 */

import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";
import { create } from "zustand";

import type { AppSettings } from "@/types/connection";
import { clock, type TimerHandle } from "@/utils/clock";
import { fireAndForget } from "@/utils/frontendLog";

/** What a bell does: a visual bell, or nothing beyond the background tab's mark. */
export type TerminalBellMode = "visual" | "off";

/** The default bell: visual. */
export const DEFAULT_TERMINAL_BELL: TerminalBellMode = "visual";

/** The effective bell mode stored in `settings` (an unknown value is the default). */
export function resolveTerminalBell(settings: Pick<AppSettings, "terminalBell">): TerminalBellMode {
  return settings.terminalBell === "off" ? "off" : DEFAULT_TERMINAL_BELL;
}

/** The class a flashing terminal carries (Terminal.css draws the wash). */
export const BELL_FLASH_CLASS = "terminal-bell-flash";

/**
 * How long a flash keeps its class (ms). With motion the wash fades within
 * the first part of it; under reduced motion it holds still for all of it,
 * and the corner chip shows for as long.
 */
export const BELL_FLASH_MS = 1000;

/** The least time between two flashes of one terminal (ms). */
export const BELL_FLASH_INTERVAL_MS = 1000;

/** The least time between two OS attention requests for the window (ms). */
export const BELL_ATTENTION_INTERVAL_MS = 30_000;

/** A terminal's visual bell. */
export interface BellFlash {
  /** Flash once, unless the last flash began less than {@link BELL_FLASH_INTERVAL_MS} ago. */
  flash(): void;
  /** Stop a running flash and forget the element. */
  dispose(): void;
}

/** The tabs whose terminal is flashing its bell right now, for the corner chip. */
const useBellRingingStore = create<{ ringing: Record<string, true> }>(() => ({ ringing: {} }));

function setBellRinging(tabId: string, on: boolean): void {
  const ringing = useBellRingingStore.getState().ringing;
  if (tabId in ringing === on) return;
  const next = { ...ringing };
  if (on) next[tabId] = true;
  else delete next[tabId];
  useBellRingingStore.setState({ ringing: next });
}

/** Whether tab `tabId`'s terminal is flashing its bell (the corner chip shows). */
export function useTerminalBellRinging(tabId: string): boolean {
  return useBellRingingStore((s) => tabId in s.ringing);
}

/**
 * Give `element` a visual bell: {@link BELL_FLASH_CLASS} for {@link BELL_FLASH_MS}.
 * Each flash also counts up the element's `data-bell-flashes`, so a system
 * test can see a flash it may poll too late to catch. With a `tabId`, the tab
 * is marked ringing for as long ({@link useTerminalBellRinging}), which draws
 * the bell chip in its corner stack.
 */
export function createBellFlash(element: HTMLElement, tabId?: string): BellFlash {
  let lastFlash: number | undefined;
  let timer: TimerHandle | undefined;
  let flashes = 0;
  const stop = () => {
    element.classList.remove(BELL_FLASH_CLASS);
    if (tabId !== undefined) setBellRinging(tabId, false);
  };
  return {
    flash() {
      const now = clock.monotonic();
      if (lastFlash !== undefined && now - lastFlash < BELL_FLASH_INTERVAL_MS) return;
      lastFlash = now;
      flashes += 1;
      element.dataset.bellFlashes = String(flashes);
      element.classList.add(BELL_FLASH_CLASS);
      if (tabId !== undefined) setBellRinging(tabId, true);
      clock.clearTimeout(timer);
      timer = clock.setTimeout(() => {
        timer = undefined;
        stop();
      }, BELL_FLASH_MS);
    },
    dispose() {
      clock.clearTimeout(timer);
      timer = undefined;
      stop();
    },
  };
}

/** When the window last asked the OS for attention, for the rate limit. */
let lastAttention: number | undefined;

/** The window's side of {@link requestBellAttention}; replaced in tests. */
export interface AttentionWindow {
  /** Whether termiHub's window has the keyboard focus. */
  isFocused: () => boolean;
  /** Ask the OS to draw attention to the window, informationally. */
  request: () => Promise<void>;
}

/** termiHub's own window: its focus and its OS attention request. */
export const defaultAttentionWindow: AttentionWindow = {
  isFocused: () => typeof document === "undefined" || document.hasFocus(),
  request: () => getCurrentWindow().requestUserAttention(UserAttentionType.Informational),
};

/**
 * Ask the OS for attention when the window is not focused, at most once per
 * {@link BELL_ATTENTION_INTERVAL_MS}. A focused window asks nothing.
 */
export function requestBellAttention(win: AttentionWindow = defaultAttentionWindow): void {
  if (win.isFocused()) return;
  const now = clock.monotonic();
  if (lastAttention !== undefined && now - lastAttention < BELL_ATTENTION_INTERVAL_MS) return;
  lastAttention = now;
  try {
    fireAndForget(win.request(), "terminal bell: request window attention");
  } catch {
    // No window to ask (a browser preview); the bell is still shown.
  }
}

/** What {@link ringTerminalBell} reads and does for one bell. */
export interface TerminalBellRing {
  /** Whether the terminal's tab is shown. */
  onScreen: boolean;
  /** The bell setting, read when the bell rings. */
  mode: TerminalBellMode;
  /** The terminal's visual bell. */
  flash: BellFlash;
  /** The window's attention seam; the Tauri window by default. */
  window?: AttentionWindow;
  /**
   * Speak the shown terminal's bell (#9458): passed only in screen-reader
   * mode; rate-limited by its owner ({@link announceShownBell}).
   */
  announce?: () => void;
}

/**
 * A terminal rang its bell: flash it (and, in screen-reader mode, announce
 * it) if its tab is shown, and ask the OS for attention if the window is not
 * focused, unless the bell is off.
 */
export function ringTerminalBell({
  onScreen,
  mode,
  flash,
  window,
  announce,
}: TerminalBellRing): void {
  if (mode === "off") return;
  if (onScreen) {
    flash.flash();
    announce?.();
  }
  requestBellAttention(window);
}

/**
 * Forget the attention rate limit (test isolation).
 *
 * @internal Test-only hook; no production code calls it.
 */
export function resetTerminalBellForTest(): void {
  lastAttention = undefined;
  useBellRingingStore.setState({ ringing: {} });
}

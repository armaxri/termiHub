/**
 * Asking the OS to draw the user's eye to termiHub's window (#9494), one
 * helper and one rate limit for every reason: the dock icon bounces once, the
 * taskbar button flashes (informational, never critical).
 *
 * It asks only while the window is not focused, and at most once per
 * {@link WINDOW_ATTENTION_INTERVAL_MS} for the whole window, whatever asked.
 * Who asks:
 *
 * - a terminal bell rings ({@link ringTerminalBell} in `terminalBell.ts`, #8495);
 * - a failure or warning reaches the notification history while the window is
 *   in the background (`recordToast` in `toastHistory.ts`), which covers every
 *   background failure toast: a failed automation run, a monitor that went
 *   down, a lost agent, a failed service.
 *
 * Success and info toasts never ask. No native system notification is shown.
 */

import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";

import { clock } from "@/utils/clock";
import { fireAndForget } from "@/utils/frontendLog";

/** The least time between two OS attention requests for the window (ms). */
export const WINDOW_ATTENTION_INTERVAL_MS = 30_000;

/** The window's side of {@link requestWindowAttention}; replaced in tests. */
export interface AttentionWindow {
  /** Whether termiHub's window has the keyboard focus. */
  isFocused: () => boolean;
  /** Ask the OS to draw attention to the window, informationally. */
  request: () => Promise<void>;
}

/** termiHub's own window: its focus and its OS attention request. */
const defaultAttentionWindow: AttentionWindow = {
  isFocused: () => typeof document === "undefined" || document.hasFocus(),
  request: () => getCurrentWindow().requestUserAttention(UserAttentionType.Informational),
};

/** The window every caller reads by default; replaced in tests. */
let currentWindow: AttentionWindow = defaultAttentionWindow;

/** When the window last asked the OS for attention, for the rate limit. */
let lastAttention: number | undefined;

/** The window seam in use: termiHub's window, or a test's. */
export function attentionWindow(): AttentionWindow {
  return currentWindow;
}

/**
 * Ask the OS for attention when the window is not focused, at most once per
 * {@link WINDOW_ATTENTION_INTERVAL_MS}. A focused window asks nothing.
 */
export function requestWindowAttention(win: AttentionWindow = currentWindow): void {
  if (win.isFocused()) return;
  const now = clock.monotonic();
  if (lastAttention !== undefined && now - lastAttention < WINDOW_ATTENTION_INTERVAL_MS) return;
  lastAttention = now;
  try {
    fireAndForget(win.request(), "request window attention");
  } catch {
    // No window to ask (a browser preview); what asked is still shown in the app.
  }
}

/**
 * Replace the window seam (`null` restores termiHub's window) and forget the
 * rate limit (test isolation).
 *
 * @internal Test-only hook; no production code calls it.
 */
export function setAttentionWindowForTest(win: AttentionWindow | null): void {
  currentWindow = win ?? defaultAttentionWindow;
  lastAttention = undefined;
}

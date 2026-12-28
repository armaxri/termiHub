import { useCallback, useRef } from "react";
import { clock } from "@/utils/clock";

/**
 * Who owns a right-click in a terminal (#3801).
 *
 * - `"app"`: the program running in the terminal enabled mouse reporting
 *   (`CSI ?1000h` and friends), so xterm already encodes the right-click as a
 *   mouse report for it. termiHub must NOT also act on it — Claude Code, for
 *   example, pastes on right-click itself (conhost-style), so termiHub's own
 *   quick-action paste on top inserted the clipboard twice.
 * - `"termihub"`: termiHub's own right-click behaviour (quick copy/paste or the
 *   context menu).
 *
 * Follows the common terminal convention (Windows Terminal, GNOME Terminal,
 * iTerm2): with mouse reporting on, a plain right-click belongs to the app and
 * Shift+right-click is the terminal's own. With reporting off nothing changes.
 */
export type TerminalRightClickRoute = "app" | "termihub";

export function routeTerminalRightClick(
  mouseReportingActive: boolean,
  shiftKey: boolean
): TerminalRightClickRoute {
  return mouseReportingActive && !shiftKey ? "app" : "termihub";
}

/**
 * Whether a `mousedown` must be kept away from xterm so it is not encoded as a
 * mouse report: a Shift+right-button press while the app has reporting on (that
 * gesture is termiHub's). xterm itself already skips Shift-modified presses on
 * Windows/Linux, but on macOS it only honours Option (and only with
 * `macOptionClickForcesSelection`), so without this the app would still get the
 * report there.
 */
export function shouldHoldBackRightClickReport(
  e: { button: number; shiftKey: boolean },
  mouseReportingActive: boolean
): boolean {
  return e.button === 2 && e.shiftKey && mouseReportingActive;
}

/**
 * How a `contextmenu` the terminal owns was raised (#9859).
 *
 * - `"pointer"`: a right-click (or a Control-click on macOS).
 * - `"keyboard"`: the keyboard context-menu key or Shift+F10. No pointer was
 *   involved, so it never runs Quick copy/paste: with nothing selected that
 *   would paste the clipboard into the shell. It opens the terminal menu.
 */
export type TerminalContextMenuGesture = "pointer" | "keyboard";

/**
 * How long a right-button (or Control+left) press keeps marking the next
 * `contextmenu` as a pointer gesture. Windows raises `contextmenu` on release,
 * so this covers a long press; a press dragged off the terminal never gets its
 * `contextmenu`, and this keeps it from turning a later Menu key into a paste.
 */
const CONTEXT_PRESS_WINDOW_MS = 5000;

/**
 * Whether a `contextmenu` came from the keyboard. A pointer right-click carries
 * `button === 2`; a keyboard one carries `button === 0`, as does a macOS
 * Control-click, which is told apart by the Control+left press before it.
 */
export function isKeyboardContextMenu(
  e: { button: number },
  contextPressAt: number | null,
  now: number
): boolean {
  if (e.button === 2) return false;
  return contextPressAt === null || now - contextPressAt > CONTEXT_PRESS_WINDOW_MS;
}

/** The two event hooks a terminal's right-click trigger wires up (#3801). */
export interface TerminalRightClickRouting {
  /**
   * `onMouseDownCapture` for the trigger wrapping the terminal. Runs before
   * xterm's own (target-phase) `mousedown` listener and stops a Shift+right
   * press from reaching it while reporting is on. It also notes a right press,
   * so the `contextmenu` that follows counts as a pointer gesture (#9859).
   */
  onMouseDownCapture: (e: React.MouseEvent, tabId: string) => void;
  /**
   * Call first in the trigger's `onContextMenu`. Returns how the gesture was
   * raised when termiHub owns it and should run its quick action / open its
   * menu; `null` when it belongs to the app — the native browser menu is then
   * suppressed and termiHub does nothing else. A keyboard gesture is always
   * termiHub's: the app never got a mouse report for it (#9859).
   */
  claimRightClick: (e: React.MouseEvent, tabId: string) => TerminalContextMenuGesture | null;
}

export function useTerminalRightClickRouting(
  isMouseReportingActive: (tabId: string) => boolean
): TerminalRightClickRouting {
  // When the last right-button (or Control+left) press landed, or null.
  const contextPressAtRef = useRef<number | null>(null);

  const onMouseDownCapture = useCallback(
    (e: React.MouseEvent, tabId: string) => {
      contextPressAtRef.current =
        e.button === 2 || (e.button === 0 && e.ctrlKey) ? clock.now() : null;
      if (shouldHoldBackRightClickReport(e, isMouseReportingActive(tabId))) {
        e.stopPropagation();
      }
    },
    [isMouseReportingActive]
  );

  const claimRightClick = useCallback(
    (e: React.MouseEvent, tabId: string): TerminalContextMenuGesture | null => {
      const pressAt = contextPressAtRef.current;
      contextPressAtRef.current = null;
      if (isKeyboardContextMenu(e, pressAt, clock.now())) return "keyboard";
      if (routeTerminalRightClick(isMouseReportingActive(tabId), e.shiftKey) === "app") {
        e.preventDefault();
        return null;
      }
      return "pointer";
    },
    [isMouseReportingActive]
  );

  return { onMouseDownCapture, claimRightClick };
}

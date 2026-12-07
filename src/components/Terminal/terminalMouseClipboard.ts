/**
 * Copy on select and middle-click paste in the terminal body (#6755).
 *
 * Linux terminal users and people coming from PuTTY or MobaXterm expect a
 * selection to land on the clipboard as soon as the mouse button is released,
 * and a middle-click to paste. Both are settings: on by default on Linux, where
 * they are the platform convention, and opt-in on macOS and Windows.
 *
 * - **Copy on select** copies the selection after a left-button `mouseup` and
 *   keeps the selection, so the user still sees what was copied.
 * - **Middle-click paste** goes through `pasteToTerminal`, so the multi-line and
 *   large-paste confirmations apply (#6748). On Linux the browser engine pastes
 *   the X11/Wayland primary selection into xterm's helper textarea on a
 *   middle-click; termiHub suppresses that native paste (#2595), so its text is
 *   taken here and handed to `pasteToTerminal` instead. When no native paste
 *   arrives (no primary selection), the clipboard is pasted.
 *
 * While the program in the terminal has mouse reporting on, a middle-click
 * belongs to it (xterm forwards it as a mouse report) and termiHub does not
 * paste, as for right-clicks (#3801).
 *
 * Middle-click on a *tab* still closes it (Tab.tsx); this only handles the
 * terminal body, which is not inside the tab strip.
 */
import { clock, type TimerHandle } from "@/utils/clock";
import type { Platform } from "@/utils/platform";

/** The two settings this module reads, as stored in `AppSettings`. */
export interface MouseClipboardSettings {
  copyOnSelect?: boolean;
  middleClickPaste?: boolean;
}

/** Whether copy on select is on: the setting, or the platform default (Linux). */
export function copyOnSelectEnabled(settings: MouseClipboardSettings, platform: Platform): boolean {
  return settings.copyOnSelect ?? platform === "linux";
}

/** Whether middle-click paste is on: the setting, or the platform default (Linux). */
export function middleClickPasteEnabled(
  settings: MouseClipboardSettings,
  platform: Platform
): boolean {
  return settings.middleClickPaste ?? platform === "linux";
}

/**
 * How long after the middle button is released the native primary-selection
 * paste may still arrive before the clipboard is pasted instead.
 */
export const PRIMARY_PASTE_WAIT_MS = 120;

/** What {@link attachTerminalMouseClipboard} needs from the terminal. */
export interface TerminalMouseClipboardDeps {
  platform: Platform;
  /** The current settings, read on every gesture so a change applies at once. */
  getSettings: () => MouseClipboardSettings;
  /** Whether the program in the terminal has turned mouse reporting on. */
  isMouseReportingActive: () => boolean;
  /** The current selection, or `undefined` when nothing is selected. */
  getSelection: () => string | undefined;
  /** Copy the selection to the clipboard (reports its own failures). */
  copySelection: (text: string) => void;
  /**
   * Paste into the terminal through `pasteToTerminal`. `text`, when given, is
   * pasted instead of the clipboard (the primary selection).
   */
  paste: (text?: string) => void;
}

/** The handle {@link attachTerminalMouseClipboard} returns. */
export interface TerminalMouseClipboard {
  /**
   * Offer a native `paste` event to the middle-click paste before it is
   * suppressed. Returns `true` when it was the primary-selection paste of a
   * middle-click and has been taken.
   */
  takeNativePaste: (e: ClipboardEvent) => boolean;
  /** Remove the listeners and cancel a pending paste. */
  dispose: () => void;
}

/**
 * Wire copy on select and middle-click paste onto a terminal's element. The
 * listeners run in the capture phase so they see each press before xterm does.
 */
export function attachTerminalMouseClipboard(
  element: HTMLElement,
  deps: TerminalMouseClipboardDeps
): TerminalMouseClipboard {
  // A middle-click termiHub owns, waiting for the native primary paste (Linux).
  let middleArmed = false;
  let fallbackTimer: TimerHandle | null = null;

  const disarm = () => {
    middleArmed = false;
    if (fallbackTimer !== null) {
      clock.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
  };

  const onMouseDown = (e: MouseEvent) => {
    if (e.button !== 1) return;
    disarm();
    if (!middleClickPasteEnabled(deps.getSettings(), deps.platform)) return;
    // The program asked for mouse reports: the middle-click is its.
    if (deps.isMouseReportingActive()) return;
    if (deps.platform === "linux") {
      // Let the engine run its primary-selection paste; it is taken below.
      middleArmed = true;
      return;
    }
    // Elsewhere a middle-click has no paste of its own; stop autoscroll.
    e.preventDefault();
    deps.paste();
  };

  const onMouseUp = (e: MouseEvent) => {
    if (e.button === 1) {
      if (middleArmed && fallbackTimer === null) {
        fallbackTimer = clock.setTimeout(() => {
          fallbackTimer = null;
          if (!middleArmed) return;
          middleArmed = false;
          // No primary selection reached us: paste the clipboard.
          deps.paste();
        }, PRIMARY_PASTE_WAIT_MS);
      }
      return;
    }
    if (e.button !== 0) return;
    if (!copyOnSelectEnabled(deps.getSettings(), deps.platform)) return;
    const selection = deps.getSelection();
    if (selection) deps.copySelection(selection);
  };

  const takeNativePaste = (e: ClipboardEvent): boolean => {
    if (!middleArmed) return false;
    const text = e.clipboardData?.getData("text/plain") ?? "";
    disarm();
    deps.paste(text || undefined);
    return true;
  };

  element.addEventListener("mousedown", onMouseDown, true);
  element.addEventListener("mouseup", onMouseUp, true);

  return {
    takeNativePaste,
    dispose: () => {
      disarm();
      element.removeEventListener("mousedown", onMouseDown, true);
      element.removeEventListener("mouseup", onMouseUp, true);
    },
  };
}

import type { Terminal as XTerm } from "@xterm/xterm";

/**
 * Clear and Reset for a terminal (#8832).
 *
 * **Clear** works like Terminal.app, iTerm2 (Cmd+K) and VS Code: the scrollback
 * and the rows above the cursor go, and the cursor row (the shell prompt, with
 * anything half-typed on it) moves to the top. Erasing the prompt line as well
 * left a blank pane that read as a hung session.
 *
 * In the alternate screen (vim, htop, less) Clear does nothing. The program
 * owns that screen and does not know it was erased, so it stays blank until the
 * program happens to redraw. The scrollback belongs to the normal screen, which
 * xterm has no API to clear while the alternate one is shown; switching screens
 * to get at it would break the running program. Leaving it alone is the only
 * option that cannot damage what the user is looking at.
 *
 * **Reset** puts the emulator back in a sane state after a program left it
 * garbled: line-drawing charset, mouse reporting, hidden cursor, alternate
 * screen, bracketed paste, application keys, scroll region, colours. It keeps
 * the scrollback and never touches the session. `xterm.reset()` would also
 * reset all that, but it replaces both buffers, so everything in the scrollback
 * would be lost: the soft reset below does not.
 */

/**
 * Leave the alternate screen whichever screen is shown. DECSC (`ESC 7`) saves
 * the cursor first, so on the normal screen the restore that `?1049l` performs
 * puts the cursor back where it was; on the alternate screen `?1049l` switches
 * to the normal screen and restores the cursor saved when the program entered.
 */
const LEAVE_ALTERNATE_SCREEN = "\x1b7\x1b[?1049l";

/**
 * DECSTR soft reset: shows the cursor, resets the charsets, SGR attributes,
 * scroll region, origin, insert and wraparound modes, application cursor keys
 * and keypad, bracketed paste, focus reporting and synchronized output.
 */
const SOFT_RESET = "\x1b[!p";

/** DECSTR leaves mouse reporting alone: switch it off, encoding included. */
const MOUSE_REPORTING_OFF = "\x1b[?1000l\x1b[?1006l";

/** What Reset writes to the terminal (to xterm only, never to the session). */
export const TERMINAL_RESET_SEQUENCE = LEAVE_ALTERNATE_SCREEN + SOFT_RESET + MOUSE_REPORTING_OFF;

/** Whether a full-screen program's alternate screen is shown. */
export function isAlternateScreen(xterm: XTerm): boolean {
  return xterm.buffer.active.type === "alternate";
}

/**
 * Clear the scrollback and the screen above the cursor row, keeping the prompt
 * line at the top. Runs once xterm has parsed what it already received, so the
 * screen it checks is the one on show. Calls `done` with whether it cleared:
 * `false` when the alternate screen is shown and it left it alone.
 */
export function clearKeepingPrompt(xterm: XTerm, done?: (cleared: boolean) => void): void {
  xterm.write("", () => {
    if (isAlternateScreen(xterm)) {
      done?.(false);
      return;
    }
    // xterm's own clear(): drops the scrollback and every row but the cursor's,
    // which becomes the first row.
    xterm.clear();
    done?.(true);
  });
}

/**
 * Erase everything, the cursor row included, and home the cursor. For a
 * terminal about to be repainted from the session's own scrollback (Reclaim),
 * where a kept prompt line would show twice.
 */
export function wipeTerminal(xterm: XTerm, done?: () => void): void {
  // \x1b[2J erases the whole viewport, cursor row included; xterm's clear()
  // would otherwise keep it as the new first row. \x1b[H homes the cursor.
  // clear() runs in the write callback, once the erase has been parsed.
  xterm.write("\x1b[2J\x1b[H", () => {
    xterm.clear();
    done?.();
  });
}

/** Soft-reset the emulator, keeping the scrollback; `done` runs once applied. */
export function softResetTerminal(xterm: XTerm, done?: () => void): void {
  xterm.write(TERMINAL_RESET_SEQUENCE, () => done?.());
}

/**
 * Make the program in the session redraw after a Reset. A PTY raises SIGWINCH
 * only when its size changes (re-sending the same size is ignored), so the size
 * is nudged one row smaller and back. The second resize reads the terminal's
 * size afresh, so a resize that landed in between is not undone. The backend
 * ignores a resize from a window that does not control the session (#1900).
 */
export async function nudgeSessionSize(
  xterm: Pick<XTerm, "cols" | "rows">,
  resize: (cols: number, rows: number) => Promise<void>
): Promise<void> {
  const { cols, rows } = xterm;
  if (rows > 1) await resize(cols, rows - 1);
  await resize(xterm.cols, xterm.rows);
}

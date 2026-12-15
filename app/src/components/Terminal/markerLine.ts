import type { Terminal as XTerm } from "@xterm/xterm";

/** ESC 7 / ESC 8: save and restore the cursor (position and attributes). */
const SAVE_CURSOR = "\x1b7";
const RESTORE_CURSOR = "\x1b8";
/** IND: move down one row, scrolling the screen when on the last row. */
const INDEX = "\x1bD";
/** CUU 1: move up one row. */
const CURSOR_UP = "\x1b[A";
/** CR + IL 1: insert a blank row at the cursor, pushing the rows below down. */
const INSERT_ROW = "\r\x1b[L";

/**
 * The escape sequence that writes `marker` as a dim line above the cursor's
 * row and puts the cursor back on that row, where it was (#7484).
 *
 * A resumed session's replayed buffer ends on the shell's prompt. A marker
 * written below it left the next command without a prompt in front of it;
 * inserted above it, the prompt stays the last line and the shell's cursor is
 * where the shell expects it. The marker is cut to `cols` so it cannot wrap
 * onto the prompt.
 */
export function markerAbovePrompt(marker: string, cols?: number): string {
  const text = cols !== undefined && cols > 0 ? Array.from(marker).slice(0, cols).join("") : marker;
  return (
    // Make room below the cursor's row, then come back to it.
    INDEX +
    CURSOR_UP +
    SAVE_CURSOR +
    // Push the prompt row down and write the marker where it was.
    INSERT_ROW +
    `\x1b[90m${text}\x1b[0m` +
    // Back to the prompt, now one row lower, at its old column.
    RESTORE_CURSOR +
    INDEX
  );
}

/** Write `marker` as a dim line above the prompt the cursor is on (#7484). */
export function writeMarkerAbovePrompt(
  xterm: Pick<XTerm, "write"> & Partial<Pick<XTerm, "cols">>,
  marker: string
): void {
  xterm.write(markerAbovePrompt(marker, xterm.cols));
}

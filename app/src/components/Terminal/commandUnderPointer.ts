import type { Terminal } from "@xterm/xterm";
import {
  getCommandMarkTracker,
  type CommandMarkTracker,
  type MarkedCommand,
} from "@/services/commandMarks";

/** The part of xterm the lookup reads: its element, its rows and its scroll. */
export type PointerTerminal = Pick<Terminal, "element" | "rows"> & {
  buffer: { active: Pick<Terminal["buffer"]["active"], "viewportY"> };
};

/** A marked command and the tracker that owns it. */
export interface CommandUnderPointer {
  tracker: CommandMarkTracker;
  command: MarkedCommand;
}

/**
 * The finished, marked command whose rows hold the point `clientY` (viewport
 * pixels) in a tab's terminal (#9862), or `null` when the point is on no
 * marked command, the terminal is not laid out or the tab has no marks. The
 * terminal menu adds Copy output and Select output for it.
 */
export function commandUnderPointer(
  tabId: string,
  xterm: PointerTerminal | undefined,
  clientY: number
): CommandUnderPointer | null {
  const tracker = getCommandMarkTracker(tabId);
  const element = xterm?.element;
  if (!tracker || !xterm || !element || xterm.rows <= 0) return null;
  const screen = element.querySelector(".xterm-screen") ?? element;
  const rect = screen.getBoundingClientRect();
  if (rect.height <= 0) return null;
  const row = Math.floor((clientY - rect.top) / (rect.height / xterm.rows));
  if (row < 0 || row >= xterm.rows) return null;
  const command = tracker.commandAtLine(xterm.buffer.active.viewportY + row);
  return command ? { tracker, command } : null;
}

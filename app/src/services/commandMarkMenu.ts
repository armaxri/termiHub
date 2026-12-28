/**
 * The command mark's menu (#9862).
 *
 * A command mark lives in xterm's own DOM, outside React, so it cannot render
 * a menu itself. A click or Enter on it asks for its menu here instead: which
 * tracker and command it belongs to and where it sits on screen.
 * `CommandMarkMenu`, mounted once in the app, draws the menu from the shared
 * Menu parts. There is at most one mark menu open.
 */
import { create } from "zustand";
import type { CommandMarkTracker, MarkedCommand } from "./commandMarks";
import type { TerminalTipAnchor } from "./terminalHoverTip";

/** An open mark menu: the command it acts on and where it points. */
export interface CommandMarkMenuRequest {
  /** The tracker of the terminal the mark is in. */
  tracker: CommandMarkTracker;
  /** The command the mark stands for. */
  command: MarkedCommand;
  /** Where the mark sits, in viewport pixels. */
  anchor: TerminalTipAnchor;
  /** What takes the focus back when the menu closes (the terminal's input). */
  returnFocus?: HTMLElement | null;
}

interface CommandMarkMenuState {
  request: CommandMarkMenuRequest | null;
}

/** The open mark menu, or `null` while none is open. */
export const useCommandMarkMenuStore = create<CommandMarkMenuState>(() => ({ request: null }));

/** Open the menu of a command mark, replacing any open one. */
export function openCommandMarkMenu(request: CommandMarkMenuRequest): void {
  useCommandMarkMenuStore.setState({ request });
}

/** Close the mark menu. */
export function closeCommandMarkMenu(): void {
  useCommandMarkMenuStore.setState({ request: null });
}

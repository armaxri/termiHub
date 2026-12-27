/**
 * The terminal text size range (#6754) and why Bigger or Smaller is off at its
 * ends (#9460, #9652): one source for the tab menu, the palette and the key.
 * Free of the store, so menu builders can import it without a cycle.
 */
import { tf } from "@/i18n/catalog";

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
 * Why Bigger (`delta` > 0) or Smaller (`delta` < 0) is off for a tab at `size`,
 * or `null` while it can still step that way. The one reason the tab menu's
 * Text size items (#9460) and the palette's Bigger / Smaller text (#9652) give.
 */
export function terminalTextSizeStepOffReason(delta: number, size: number): string | null {
  const limit = terminalTextSizeLimit(size);
  if (delta > 0 && limit === "largest") return tf("terminal.textSize.biggerOff", { size });
  if (delta < 0 && limit === "smallest") return tf("terminal.textSize.smallerOff", { size });
  return null;
}

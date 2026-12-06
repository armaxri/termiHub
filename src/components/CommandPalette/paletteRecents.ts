/**
 * What was picked in the command palette lately (#6478), newest first, by
 * entry key ("command:new-terminal", "connection:<id>"). The palette lists
 * them under "Recent" while its query is empty. Kept for this window's life.
 */

/** How many picks "Recent" lists. */
export const MAX_PALETTE_RECENTS = 5;

let recents: string[] = [];

/** Remember a pick: it moves to the front, and the oldest falls off. */
export function rememberPaletteEntry(key: string): void {
  recents = [key, ...recents.filter((k) => k !== key)].slice(0, MAX_PALETTE_RECENTS);
}

/** The recent picks, newest first. */
export function paletteRecents(): readonly string[] {
  return recents;
}

/** Forget every pick (tests). */
export function clearPaletteRecents(): void {
  recents = [];
}

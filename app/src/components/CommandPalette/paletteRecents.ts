/**
 * What was picked in the command palette lately (#6478), newest first, by
 * entry key ("command:new-terminal", "connection:<id>"). The palette lists
 * them under "Recent" while its query is empty. A row can be removed (with
 * Undo) and the list cleared, as Recent sessions' can (#9780).
 *
 * Kept in `AppSettings.paletteRecents` (#6676), so the list survives a restart
 * and every window shares it. A pick is shown at once, before the settings
 * region folds the write back in.
 */

import { useAppStore } from "@/store/appStoreHandle";
import { currentSettingsView } from "@/store/settingsBridge";

/** How many picks "Recent" lists. */
export const MAX_PALETTE_RECENTS = 5;

/**
 * The last pick not yet folded into the settings region: shown while the
 * stored list is still the one it replaced (`from`).
 */
let pending: { from: unknown; to: readonly string[] } | null = null;

/** The stored list as written: unique strings, newest first, at most the cap. */
export function sanitizePaletteRecents(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const keys = raw.filter((k): k is string => typeof k === "string" && k !== "");
  return [...new Set(keys)].slice(0, MAX_PALETTE_RECENTS);
}

/**
 * The list after picking `key`: it moves to the front, keys whose target is
 * gone (`isGone`) are dropped, and the oldest falls off.
 */
export function nextPaletteRecents(
  current: readonly string[],
  key: string,
  isGone: (key: string) => boolean = () => false
): string[] {
  const rest = current.filter((k) => k !== key && !isGone(k));
  return [key, ...rest].slice(0, MAX_PALETTE_RECENTS);
}

/**
 * The list with `key` put back at `index` (an Undo): after whatever changed
 * meanwhile, not listed twice, and capped.
 */
export function restoredPaletteRecents(
  current: readonly string[],
  key: string,
  index: number
): string[] {
  if (current.includes(key)) return [...current];
  const next = [...current];
  next.splice(Math.min(index, next.length), 0, key);
  return next.slice(0, MAX_PALETTE_RECENTS);
}

/** Who wants to hear that a remove, a clear or an Undo changed the list. */
const listeners = new Set<() => void>();

/**
 * Hear about each remove, clear and Undo, so an open palette lists the change
 * at once. Picks are not announced: a pick closes the palette.
 */
export function subscribePaletteRecents(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Save `next`, and show it at once, before the settings region folds it in. */
function save(next: string[]): void {
  const settings = currentSettingsView();
  pending = { from: settings.paletteRecents, to: next };
  void useAppStore.getState().updateSettingsWith((s) => ({ ...s, paletteRecents: next }));
}

/** Save `next` and tell the open palette. */
function saveAndAnnounce(next: string[]): void {
  save(next);
  for (const listener of listeners) listener();
}

/** The recent picks, newest first. */
export function paletteRecents(): readonly string[] {
  const stored = currentSettingsView().paletteRecents;
  if (pending && pending.from === stored) return pending.to;
  pending = null;
  return sanitizePaletteRecents(stored);
}

/**
 * Remember a pick and save the list. `isGone` names keys whose target no
 * longer exists (a deleted connection), so they are pruned as it is saved.
 */
export function rememberPaletteEntry(key: string, isGone?: (key: string) => boolean): void {
  const current = paletteRecents();
  const next = nextPaletteRecents(current, key, isGone);
  if (next.length === current.length && next.every((k, i) => k === current[i])) return;
  save(next);
}

/**
 * Remove one pick from the list and save it; returns the Undo, which puts it
 * back where it was (the shared delete flow's `removeNow`, #9780).
 */
export function removePaletteRecent(key: string): () => void {
  const current = paletteRecents();
  const index = current.indexOf(key);
  if (index < 0) return () => {};
  saveAndAnnounce(current.filter((k) => k !== key));
  return () => saveAndAnnounce(restoredPaletteRecents(paletteRecents(), key, index));
}

/** Empty the list and save it (#9780). */
export function clearAllPaletteRecents(): void {
  if (paletteRecents().length === 0) return;
  saveAndAnnounce([]);
}

/** Forget the unsaved pick (tests). */
export function clearPaletteRecents(): void {
  pending = null;
}

import { EMPTY_NAV_HISTORY, type NavHistory } from "@/utils/fileBrowserNav";

/**
 * The Back/Forward histories of the sidebar file browser (#7101), one per
 * browsed session (`local`, or `session:<id>`), in memory only. They live at
 * module level so hiding and showing the Files sidebar keeps them; switching
 * to another session's tab shows that session's own history.
 */
const histories = new Map<string, NavHistory>();
const listeners = new Set<() => void>();

/** How many sessions keep a history; the least recently used one goes first. */
export const SIDEBAR_HISTORY_SESSIONS = 32;

/** The history of the browser keyed `key` (empty when it has none yet). */
export function readSidebarNavHistory(key: string | null): NavHistory {
  return (key && histories.get(key)) || EMPTY_NAV_HISTORY;
}

/** Replace the history of `key` and notify the subscribed browsers. */
export function writeSidebarNavHistory(key: string, history: NavHistory): void {
  histories.delete(key);
  histories.set(key, history);
  while (histories.size > SIDEBAR_HISTORY_SESSIONS) {
    const oldest = histories.keys().next().value;
    if (oldest === undefined) break;
    histories.delete(oldest);
  }
  listeners.forEach((listener) => listener());
}

/** Subscribe to history changes (`useSyncExternalStore`). */
export function subscribeSidebarNavHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Forget every history (tests). */
export function resetSidebarNavHistories(): void {
  histories.clear();
  listeners.forEach((listener) => listener());
}

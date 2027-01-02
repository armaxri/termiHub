/**
 * The last folders Move to… / Copy to… sent items into, per host (#10184).
 * The dialog lists them under its path field, so moving into the same place
 * again is one click. Keyed by the file-bookmark scope (`fileBookmarkScope`),
 * which names a host stably across reconnects; kept in `localStorage`.
 */

/** `localStorage` key of the recent destinations. */
export const MOVE_DESTINATIONS_KEY = "termihub.moveDestinations";

/** How many destinations one host keeps. */
export const MAX_MOVE_DESTINATIONS = 5;

/** How many hosts the store keeps (the least recently used goes first). */
const MAX_SCOPES = 30;

type Store = Record<string, string[]>;

function readStore(): Store {
  try {
    const raw = window.localStorage.getItem(MOVE_DESTINATIONS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const store: Store = {};
    for (const [scope, list] of Object.entries(parsed)) {
      if (Array.isArray(list)) {
        store[scope] = list.filter((p): p is string => typeof p === "string" && p !== "");
      }
    }
    return store;
  } catch {
    // A broken or blocked store reads as no recent destinations.
    return {};
  }
}

/** The recent destinations of `scope`, latest first. Never throws. */
export function moveDestinations(scope: string | null): string[] {
  if (!scope) return [];
  return readStore()[scope] ?? [];
}

/** Remember `dir` as the latest destination of `scope`. Never throws. */
export function rememberMoveDestination(scope: string | null, dir: string): void {
  if (!scope || !dir) return;
  const store = readStore();
  const list = [dir, ...(store[scope] ?? []).filter((p) => p !== dir)];
  delete store[scope];
  // The scope just used goes last, so the oldest scope is the one dropped.
  const next: Store = { ...store, [scope]: list.slice(0, MAX_MOVE_DESTINATIONS) };
  const scopes = Object.keys(next);
  for (const old of scopes.slice(0, Math.max(0, scopes.length - MAX_SCOPES))) delete next[old];
  try {
    window.localStorage.setItem(MOVE_DESTINATIONS_KEY, JSON.stringify(next));
  } catch {
    // Storage blocked or full: the dialog simply lists no recent destinations.
  }
}

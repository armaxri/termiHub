/**
 * Stores this build left alone because a newer termiHub wrote them (#9368).
 *
 * The backend reports each such file once, as a `newerVersion` recovery
 * warning (#8571), and keeps refusing to save over it. The frontend keeps
 * those warnings in `recoveryWarnings` for the whole run, so after the
 * recovery dialog closes the app still knows which lists are locked: their
 * empty lists say why instead of looking like a fresh install, and creating in
 * them is refused up front instead of failing on save.
 */
import type { RecoveryWarning } from "@/types/connection";

/** A store whose items a sidebar lists and the user can create. */
export type LockedStore = "connections" | "tunnels" | "fileServers" | "workspaces";

/** The file each store is saved in, as the backend names it in a warning. */
const LOCKED_STORE_FILES: Record<LockedStore, string> = {
  connections: "connections.json",
  tunnels: "tunnels.json",
  fileServers: "embedded_servers.json",
  workspaces: "workspaces.json",
};

/** What each store holds, in the user's words. */
const STORE_WORDS: Record<LockedStore, string> = {
  connections: "connections",
  tunnels: "SSH tunnels",
  fileServers: "file servers",
  workspaces: "workspaces",
};

const ORDER: readonly LockedStore[] = ["connections", "tunnels", "fileServers", "workspaces"];

/**
 * The stores a newer termiHub wrote, in list order. `undefined` (a store state
 * replaced without the dialogs slice, as some tests do) locks nothing.
 */
export function lockedStores(warnings: readonly RecoveryWarning[] | undefined): LockedStore[] {
  if (!warnings) return [];
  const files = new Set(warnings.filter((w) => w.kind === "newerVersion").map((w) => w.fileName));
  return ORDER.filter((store) => files.has(LOCKED_STORE_FILES[store]));
}

/** Whether `store` is locked by a newer termiHub's file. */
export function isStoreLocked(
  warnings: readonly RecoveryWarning[] | undefined,
  store: LockedStore
): boolean {
  return lockedStores(warnings).includes(store);
}

/** "connections", "SSH tunnels and file servers". */
function storeWords(stores: readonly LockedStore[]): string {
  const words = stores.map((s) => STORE_WORDS[s]);
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** The locked state's heading: "Your connections were saved by a newer termiHub". */
export function lockedStoreTitle(stores: readonly LockedStore[]): string {
  // Every store's words are plural: "connections", "SSH tunnels".
  return `Your ${storeWords(stores)} were saved by a newer termiHub`;
}

/** The locked state's one line: why the list is empty and what is safe. */
export const LOCKED_STORE_DESCRIPTION =
  "They are hidden in this version, and nothing is saved over them. Get the latest version to see and change them.";

/**
 * Why creating in `stores` is off, as a disabled control or a refused action
 * says it: "Your connections were saved by a newer termiHub. Get the latest
 * version to add more."
 */
export function lockedCreateReason(stores: readonly LockedStore[]): string {
  return `${lockedStoreTitle(stores)}. Get the latest version to add more.`;
}

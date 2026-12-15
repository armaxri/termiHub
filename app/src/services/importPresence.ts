/**
 * "Is this already in termiHub?" for every importer (#6698, #6812).
 *
 * Importing the same source twice (an `~/.ssh/config`, a PuTTY registry, a
 * MobaXterm file) must not quietly add "web (2)" next to every connection the
 * first run created. Each importer asks this one helper which of its rows are
 * already present, so they all match the same way and say so with the same
 * words.
 *
 * A row counts as present in a folder when a connection of the same type in
 * that folder either has the row's name (the name the importer saves it under)
 * or reaches the same endpoint: user, host, port and jump chain, so a
 * connection renamed after an earlier import still matches. Matching is per
 * folder: the same host may live in two folders on purpose. Rows without a
 * host (a serial port, a local shell) match by name only.
 */

import type { SavedConnection } from "@/types/connection";

/** The row label of a present item that is left out (the default). */
export const PRESENT_SKIPPED_LABEL = "Already in this folder, skipped";

/** The row label of a present item the user chose to import again. */
export const PRESENT_COPY_LABEL = "Already in this folder, imported again as a copy";

/** What an importer knows about one row it could create. */
export interface ImportCandidate {
  /** The name the connection would be saved under (before ` (2)` disambiguation). */
  name: string;
  /** The termiHub connection type, e.g. `ssh`, `telnet`, `serial`. */
  type: string;
  /** The connection settings (`host`, `port`, `username`, `proxyJump`, …). */
  settings: Record<string, unknown>;
}

/**
 * Lowercased `user@host:port|jump>chain` of a settings record, or `null` when it
 * names no host. A missing or unparsable port counts as 22, the SSH default, on
 * both sides, so it never decides a match on its own.
 */
export function endpointKey(settings: Record<string, unknown>): string | null {
  const { host, port, username, proxyJump } = settings;
  if (typeof host !== "string" || host.trim() === "") return null;
  const user = typeof username === "string" ? username.trim() : "";
  const p = typeof port === "number" ? port : Number(port) || 22;
  const via = Array.isArray(proxyJump)
    ? proxyJump
        .map((hop) =>
          hop && typeof hop === "object" && "host" in hop ? String(hop.host).toLowerCase() : ""
        )
        .join(">")
    : "";
  return `${user}@${host.trim().toLowerCase()}:${p}|${via}`;
}

/** The names and endpoints of one type in one folder. */
interface FolderIndex {
  names: Set<string>;
  endpoints: Set<string>;
}

/**
 * Index `existing` once and answer {@link ImportCandidate} lookups against any
 * folder. Use it when one import spans several folders (MobaXterm recreates its
 * folder tree); {@link presentInFolder} is the one-folder shorthand.
 */
export function createPresenceIndex(existing: readonly SavedConnection[]) {
  const byFolderAndType = new Map<string, FolderIndex>();
  const keyOf = (folderId: string | null, type: string) => `${type}\u0000${folderId ?? ""}`;
  for (const conn of existing) {
    const key = keyOf(conn.folderId ?? null, conn.config.type);
    let index = byFolderAndType.get(key);
    if (!index) {
      index = { names: new Set(), endpoints: new Set() };
      byFolderAndType.set(key, index);
    }
    index.names.add(conn.name);
    const endpoint = endpointKey(conn.config.config ?? {});
    if (endpoint !== null) index.endpoints.add(endpoint);
  }
  return {
    /** Whether `candidate` is already in `folderId` (`null` = root). */
    isPresent(candidate: ImportCandidate, folderId: string | null): boolean {
      const index = byFolderAndType.get(keyOf(folderId, candidate.type));
      if (!index) return false;
      if (index.names.has(candidate.name)) return true;
      const endpoint = endpointKey(candidate.settings);
      return endpoint !== null && index.endpoints.has(endpoint);
    },
  };
}

/**
 * The indexes of `candidates` already present in `folderId` (`null` = root)
 * among `existing`.
 */
export function presentInFolder(
  candidates: readonly ImportCandidate[],
  folderId: string | null,
  existing: readonly SavedConnection[]
): Set<number> {
  const index = createPresenceIndex(existing);
  const present = new Set<number>();
  candidates.forEach((candidate, i) => {
    if (index.isPresent(candidate, folderId ?? null)) present.add(i);
  });
  return present;
}

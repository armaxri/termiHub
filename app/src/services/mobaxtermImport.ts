/**
 * Helpers for the MobaXterm import flow (#4850).
 *
 * The backend command `preview_mobaxterm_import` returns every saved MobaXterm
 * session as a {@link MobaxtermSession} — importable ones carry a termiHub
 * connection type plus settings, skipped ones a reason. These pure helpers turn
 * the user's selection into the folders and saved connections to persist,
 * recreating MobaXterm's folder tree under a chosen target folder. Kept side
 * effect free so the mapping and collision handling are unit-testable.
 */

import type { ConnectionFolder, MobaxtermSession, SavedConnection } from "@/types/connection";
import { uniqueConnectionName } from "@/services/sshConfigImport";
import { createPresenceIndex } from "@/services/importPresence";
import { clock } from "@/utils/clock";

/** The folders and connections an import creates, parents before children. */
export interface MobaxtermImportPlan {
  folders: ConnectionFolder[];
  connections: SavedConnection[];
}

/** Whether a preview session can be imported (it has a type and settings). */
export function isImportable(session: MobaxtermSession): boolean {
  return Boolean(session.connectionType && session.settings && !session.skipReason);
}

/**
 * The backend's path-based folder id for `name` under `parentId` — mirrors
 * `compute_folder_id` in `app/src-tauri/src/connection/tree.rs` (`%` and `/` in the
 * name are percent-encoded, levels joined by `/`). Using the same id the store
 * derives on reload keeps connections attached to a freshly created folder.
 */
export function folderPathId(parentId: string | null, name: string): string {
  const encoded = name.replace(/%/g, "%25").replace(/\//g, "%2F");
  return parentId ? `${parentId}/${encoded}` : encoded;
}

/**
 * Build the folders and connections for the selected sessions, placed under
 * `targetFolderId` (`null` = root) with MobaXterm's folder path recreated
 * below it. Existing folders with the same name and parent are reused rather
 * than duplicated. Connection names are made unique within their folder
 * (` (2)`, ` (3)`, … — the same rule as the `~/.ssh/config` import), against
 * both what is already there and earlier sessions of the same import, so
 * MobaXterm's duplicate names never collide.
 */
export function buildMobaxtermImportPlan(
  sessions: MobaxtermSession[],
  targetFolderId: string | null,
  existingFolders: ConnectionFolder[],
  existingConnections: SavedConnection[]
): MobaxtermImportPlan {
  const allFolders = [...existingFolders];
  const newFolders: ConnectionFolder[] = [];
  const takenByFolder = new Map<string | null, Set<string>>();

  const takenIn = (folderId: string | null): Set<string> => {
    let taken = takenByFolder.get(folderId);
    if (!taken) {
      taken = new Set(
        existingConnections.filter((c) => (c.folderId ?? null) === folderId).map((c) => c.name)
      );
      takenByFolder.set(folderId, taken);
    }
    return taken;
  };

  const resolveFolder = (path: string[]): string | null => {
    let parent = targetFolderId;
    for (const level of path) {
      const found = allFolders.find((f) => (f.parentId ?? null) === parent && f.name === level);
      if (found) {
        parent = found.id;
        continue;
      }
      const folder: ConnectionFolder = {
        id: folderPathId(parent, level),
        name: level,
        parentId: parent,
        isExpanded: true,
      };
      allFolders.push(folder);
      newFolders.push(folder);
      parent = folder.id;
    }
    return parent;
  };

  const now = clock.now();
  const connections = sessions.filter(isImportable).map((session, i) => {
    const folderId = resolveFolder(session.folderPath);
    const taken = takenIn(folderId);
    const name = uniqueConnectionName(session.name, taken);
    taken.add(name);
    const connection: SavedConnection = {
      id: `conn-${now}-${i}`,
      name,
      config: {
        type: session.connectionType as string,
        config: { ...(session.settings as Record<string, unknown>) },
      },
      folderId,
    };
    // MobaXterm's per-session font/cursor (#4854) become per-connection options.
    if (session.terminalOptions) connection.terminalOptions = { ...session.terminalOptions };
    return connection;
  });

  return { folders: newFolders, connections };
}

/**
 * The id of the existing folder `path` resolves to under `targetFolderId`, or
 * `undefined` when a level of it does not exist yet (the import would create it,
 * so nothing can be in it).
 */
function existingFolderFor(
  path: string[],
  targetFolderId: string | null,
  folders: ConnectionFolder[]
): string | null | undefined {
  let parent = targetFolderId;
  for (const level of path) {
    const found = folders.find((f) => (f.parentId ?? null) === parent && f.name === level);
    if (!found) return undefined;
    parent = found.id;
  }
  return parent;
}

/**
 * Keys of the importable `sessions` already in termiHub (#6812): a connection of
 * the same type in the folder the session would land in, with the session's
 * name or the same user, host, port and jump chain — the rule every importer
 * shares ({@link createPresenceIndex}). The dialogs leave these unticked, so a
 * second import adds nothing unless the user asks for copies.
 */
export function presentImportSessions(
  sessions: MobaxtermSession[],
  targetFolderId: string | null,
  existingFolders: ConnectionFolder[],
  existingConnections: SavedConnection[]
): Set<string> {
  const index = createPresenceIndex(existingConnections);
  const present = new Set<string>();
  for (const session of sessions.filter(isImportable)) {
    const folderId = existingFolderFor(session.folderPath, targetFolderId, existingFolders);
    if (folderId === undefined) continue;
    const candidate = {
      name: session.name,
      type: session.connectionType as string,
      settings: session.settings as Record<string, unknown>,
    };
    if (index.isPresent(candidate, folderId)) present.add(session.key);
  }
  return present;
}

/** `Lab / Switches`, or "" for a session at MobaXterm's root. */
export function folderLabel(path: string[]): string {
  return path.join(" / ");
}

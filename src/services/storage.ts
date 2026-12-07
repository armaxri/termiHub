/**
 * Connection persistence via Tauri backend.
 */

import { SavedConnection, ConnectionFolder, ExternalFileError } from "@/types/connection";
import {
  loadConnectionsAndFolders,
  saveConnection,
  deleteConnectionFromBackend,
  moveConnectionToFile,
  saveConnectionToFile,
  saveFolder,
  moveFolderInBackend,
  deleteFolderFromBackend,
  getSettings,
  saveSettings,
  reloadExternalConnections,
  SavedRemoteAgent,
  saveRemoteAgent,
  deleteRemoteAgentFromBackend,
  reorderRemoteAgents as apiReorderRemoteAgents,
  reorderConnections as apiReorderConnections,
  getRecoveryWarnings,
  duplicateConnectionInBackend,
  type DuplicatedConnection,
} from "./api";

/** Load all saved connections, folders, and agents from the backend (unified) */
export async function loadConnections(): Promise<{
  connections: SavedConnection[];
  folders: ConnectionFolder[];
  agents: SavedRemoteAgent[];
  externalErrors: ExternalFileError[];
}> {
  return await loadConnectionsAndFolders();
}

/**
 * Persist a connection (add or update), returning its **persisted** id.
 *
 * The backend recomputes the id from folder + name, so it can differ from the
 * editor's optimistic `conn-<timestamp>` id. Callers reconcile their in-memory
 * copy with the returned id so a credential is never stored under the stale id.
 */
export async function persistConnection(connection: SavedConnection): Promise<string> {
  return await saveConnection(connection);
}

/**
 * Persist `connection` as a duplicate of `originalId` (#6841): the backend
 * places it after the original and copies the original's stored secrets.
 */
export async function persistDuplicate(
  connection: SavedConnection,
  originalId: string,
  originalSource: string | null
): Promise<DuplicatedConnection> {
  return await duplicateConnectionInBackend(connection, originalId, originalSource);
}

/** Delete a connection from persistent storage */
export async function removeConnection(id: string, sourceFile?: string | null): Promise<void> {
  await deleteConnectionFromBackend(id, sourceFile);
}

/** Move a connection between storage files */
export { moveConnectionToFile };

/** Save an edited connection into a different storage file in one step (#3590) */
export { saveConnectionToFile };

/** Persist a folder (add or update) */
export async function persistFolder(folder: ConnectionFolder): Promise<void> {
  await saveFolder(folder);
}

/** Move a folder (#6839); resolves with its id after the move. */
export async function persistFolderMove(
  folderId: string,
  parentId: string | null,
  index: number | null
): Promise<string> {
  return await moveFolderInBackend(folderId, parentId, index);
}

/** Delete a folder from persistent storage */
export async function removeFolder(id: string): Promise<void> {
  await deleteFolderFromBackend(id);
}

/** Persist a remote agent (add or update) */
export async function persistAgent(agent: SavedRemoteAgent): Promise<void> {
  await saveRemoteAgent(agent);
}

/** Delete a remote agent from persistent storage */
export async function removeAgent(id: string): Promise<void> {
  await deleteRemoteAgentFromBackend(id);
}

/** Reorder remote agents */
export async function reorderAgents(agentIds: string[]): Promise<void> {
  await apiReorderRemoteAgents(agentIds);
}

/** Reorder saved connections */
export async function reorderConnections(connectionIds: string[]): Promise<void> {
  await apiReorderConnections(connectionIds);
}

/** Get application settings */
export { getSettings };

/** Save application settings */
export { saveSettings };

/** Reload external connection files */
export { reloadExternalConnections };

/** Get recovery warnings from app startup */
export { getRecoveryWarnings };

/**
 * Validation for renaming a saved connection in place (#7966): F2 or the row
 * menu's "Rename" in the connection tree, an agent's tree and Favorites, and
 * a remote agent's header row (#8468).
 *
 * The check and its words are the connection editor's (`takenNames` in
 * `ConnectionEditor.tsx`): names are compared trimmed and case-insensitively,
 * among the connection's peers only, so the inline field never accepts a name
 * the editor would refuse.
 */

import type { SavedConnection } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";

/** Whose peers a name must not repeat. */
export type ConnectionRenameScope = "connection" | "agentDefinition" | "agent";

const TAKEN_MESSAGE: Record<ConnectionRenameScope, string> = {
  connection: "A connection with this name already exists in this folder.",
  agentDefinition: "A definition with this name already exists on this agent.",
  agent: "A remote agent with this name already exists.",
};

/**
 * Why `name` cannot be the connection's new name, or `null` when it can.
 *
 * @param name The trimmed candidate name.
 * @param peerNames The names it must not repeat: a saved connection's
 *   siblings in its folder, an agent definition's siblings on its agent (the
 *   item itself left out).
 */
export function connectionRenameError(
  name: string,
  peerNames: Iterable<string>,
  scope: ConnectionRenameScope
): string | null {
  const key = name.trim().toLowerCase();
  if (!key) return "Enter a name.";
  for (const peer of peerNames) {
    if (peer.trim().toLowerCase() === key) return TAKEN_MESSAGE[scope];
  }
  return null;
}

/**
 * {@link connectionRenameError} for saved connection `id` among `connections`:
 * its peers are the other connections in its folder.
 */
export function savedConnectionRenameError(
  connections: readonly Pick<SavedConnection, "id" | "name" | "folderId">[],
  id: string,
  name: string
): string | null {
  const folderId = connections.find((c) => c.id === id)?.folderId ?? null;
  const peers = connections.filter((c) => c.id !== id && c.folderId === folderId);
  return connectionRenameError(
    name,
    peers.map((c) => c.name),
    "connection"
  );
}

/**
 * {@link connectionRenameError} for an agent's saved connection `id` among
 * the agent's `definitions`: its peers are all the agent's other ones.
 */
export function agentDefinitionRenameError(
  definitions: readonly Pick<AgentDefinitionInfo, "id" | "name">[],
  id: string,
  name: string
): string | null {
  return connectionRenameError(
    name,
    definitions.filter((d) => d.id !== id).map((d) => d.name),
    "agentDefinition"
  );
}

/**
 * {@link connectionRenameError} for remote agent `id` among `agents`: its
 * peers are all the other agents, as in the agent's editor (#8468).
 */
export function remoteAgentRenameError(
  agents: readonly { id: string; name: string }[],
  id: string,
  name: string
): string | null {
  return connectionRenameError(
    name,
    agents.filter((a) => a.id !== id).map((a) => a.name),
    "agent"
  );
}

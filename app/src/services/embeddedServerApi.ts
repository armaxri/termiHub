/**
 * Tauri command wrappers for embedded server operations.
 */

import { invoke } from "@tauri-apps/api/core";
import type { AgentAddressesResult } from "@/types/generated/AgentAddressesResult";
import type { ListFolder } from "@/types/generated/ListFolder";
import { EmbeddedServerConfig, NetworkInterface, ServerActivity } from "@/types/embeddedServer";

/** Add or update an embedded server configuration. */
export async function saveEmbeddedServer(config: EmbeddedServerConfig): Promise<void> {
  await invoke("save_embedded_server", { config });
}

/** Store the user's order of the file servers: the full id order (#9278). */
export async function reorderEmbeddedServers(serverIds: string[]): Promise<void> {
  await invoke("reorder_embedded_servers", { serverIds });
}

/** Store the whole folder list of the file servers (#9278). */
export async function saveEmbeddedServerFolders(folders: ListFolder[]): Promise<void> {
  await invoke("save_embedded_server_folders", { folders });
}

/** Delete a file-server folder; what is in it moves to its parent (#9278). */
export async function deleteEmbeddedServerFolder(folderId: string): Promise<void> {
  await invoke("delete_embedded_server_folder", { folderId });
}

/** Put file servers into a folder; `null` is the top level (#9278). */
export async function moveEmbeddedServersToFolder(
  serverIds: string[],
  folderId: string | null
): Promise<void> {
  await invoke("move_embedded_servers_to_folder", { serverIds, folderId });
}

/** Delete an embedded server configuration by ID. */
export async function deleteEmbeddedServer(serverId: string): Promise<void> {
  await invoke("delete_embedded_server", { serverId });
}

/**
 * Read a server's access log and detailed stats. Only entries
 * with a sequence number above `sinceSeq` are returned, so callers can poll
 * incrementally. Resolves `null` when the server has no desktop-hosted log
 * (never started on this computer, or hosted on an agent).
 */
export async function getEmbeddedServerActivity(
  serverId: string,
  sinceSeq?: number
): Promise<ServerActivity | null> {
  return await invoke<ServerActivity | null>("get_embedded_server_activity", {
    serverId,
    sinceSeq: sinceSeq ?? null,
  });
}

/**
 * Clear a server's access log and its request/error/top counters; with
 * `upToSeq`, only the requests up to that `seq` (#9830).
 */
export async function clearEmbeddedServerActivity(
  serverId: string,
  upToSeq?: number
): Promise<void> {
  await invoke("clear_embedded_server_activity", { serverId, upToSeq: upToSeq ?? null });
}

/** Start a server by ID. */
export async function startEmbeddedServer(serverId: string): Promise<void> {
  await invoke("start_embedded_server", { serverId });
}

/** Stop a running server by ID. */
export async function stopEmbeddedServer(serverId: string): Promise<void> {
  await invoke("stop_embedded_server", { serverId });
}

/** Bring back a server that was just deleted, with its password. */
export async function restoreEmbeddedServer(serverId: string): Promise<void> {
  await invoke("restore_embedded_server", { serverId });
}

/** Take back the stop of a server that its agent has not got yet. */
export async function keepEmbeddedServerRunning(serverId: string): Promise<void> {
  await invoke("keep_embedded_server_running", { serverId });
}

/** The network addresses of a connected agent's machine (#6086). */
export async function listAgentAddresses(agentId: string): Promise<AgentAddressesResult> {
  return await invoke<AgentAddressesResult>("list_agent_addresses", { agentId });
}

/** Ask the agents about the servers they run, now. */
export async function checkEmbeddedServers(): Promise<void> {
  await invoke("check_embedded_servers");
}

/**
 * Return all local IPv4 interfaces available as bind addresses.
 * Always includes loopback (127.0.0.1) first and all-interfaces (0.0.0.0) last.
 */
export async function listNetworkInterfaces(): Promise<NetworkInterface[]> {
  return await invoke<NetworkInterface[]>("list_network_interfaces");
}

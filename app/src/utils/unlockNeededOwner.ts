/**
 * Who asked, when a backend read hit the locked credential store (#9318).
 *
 * The `credential-store-unlock-needed` event carries the credential key's
 * owner id. This turns it into what the unlock dialog can name: a file server
 * (which is started again once unlocked), a saved connection or an agent. An
 * owner the UI cannot name (a host-keyed sudo password, an `agent-graphical:`
 * key, an event without an owner) still opens the dialog, with the neutral
 * line "A background task needs a saved password.": otherwise the read would
 * fail and the user would never see why. Nothing is started after it.
 */

import { currentAgentsView } from "@/store/agentsBridge";
import { useAppStore } from "@/store/appStore";
import { currentConnectionsView } from "@/store/connectionsBridge";
import type { UnlockWaiter } from "@/store/slices/credentialStoreSlice";
import type { UnlockNeededRequest } from "@/services/events";
import { connectionTypeDisplayName } from "@/utils/connectionTypeDisplayName";
import type { UnlockingService } from "@/utils/unlockThenStartService";

/** Prefix of an embedded-server credential owner id (`embedded-server:<id>:<slot>`). */
const EMBEDDED_SERVER_PREFIX = "embedded-server:";

/** What an unlock-needed read is for. */
export type UnlockNeededOwner =
  /** A file server whose start failed: name it and start it again. */
  | { kind: "service"; service: UnlockingService }
  /** A connection or agent read, or an unnamed background read: name what can be named. */
  | { kind: "waiter"; waiter: UnlockWaiter };

/** The server id in `embedded-server:<id>:<slot>`, or `undefined` for another owner. */
function embeddedServerId(ownerId: string): string | undefined {
  if (!ownerId.startsWith(EMBEDDED_SERVER_PREFIX)) return undefined;
  const rest = ownerId.slice(EMBEDDED_SERVER_PREFIX.length);
  const slot = rest.lastIndexOf(":");
  return slot > 0 ? rest.slice(0, slot) : rest;
}

/** Resolve the owner of an unlock-needed read; an unnamed one gets the neutral waiter. */
export function resolveUnlockNeededOwner(request: UnlockNeededRequest | null): UnlockNeededOwner {
  if (!request) return { kind: "waiter", waiter: { name: "", secret: "password" } };
  const { ownerId, secret } = request;

  const serverId = embeddedServerId(ownerId);
  if (serverId !== undefined) {
    const server = useAppStore.getState().embeddedServers.find((s) => s.id === serverId);
    // A server not listed (yet) still says a background task asked.
    if (!server) return { kind: "waiter", waiter: { name: "", secret } };
    return { kind: "service", service: { kind: "fileServer", id: server.id, name: server.name } };
  }

  const connection = currentConnectionsView().connections.find((c) => c.id === ownerId);
  if (connection) {
    const transport = connectionTypeDisplayName(connection.config.type);
    return {
      kind: "waiter",
      waiter: { name: connection.name, ...(transport ? { transport } : {}), secret },
    };
  }

  const agent = currentAgentsView().remoteAgents.find((a) => a.id === ownerId);
  if (agent) return { kind: "waiter", waiter: { name: agent.name, secret } };

  // No owner the UI can name: still ask, with the neutral background line.
  return { kind: "waiter", waiter: { name: "", secret } };
}

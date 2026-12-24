/**
 * Open a connection saved on a remote agent from away from the agent's tree:
 * the Favorites group (#7237) and the command palette (#8516). The agent
 * connects first when needed, the way every "Connect agent" does.
 */
import { toast } from "@/components/ui";
import { listAgentConnections } from "@/services/api";
import { currentAgentsView } from "@/store/agentsBridge";
import { useAppStore } from "@/store/appStore";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";
import { openAgentDefinition } from "@/utils/openAgentDefinition";

/** "Connect agent" as `useConnectAgent` gives it: `false` when it did not connect. */
export type ConnectAgent = (agentId: string) => Promise<boolean>;

/** A connection saved on an agent, as a favorite or a palette entry names it. */
export interface AgentConnectionRef {
  agent: Pick<RemoteAgentDefinition, "id" | "name">;
  definitionId: string;
  /** Its look: the name says which connection a toast means. */
  details: { name: string };
  /** The definition, when known; else it is looked up once the agent is connected. */
  definition?: AgentDefinitionInfo | null;
}

/**
 * The connection's definition, connecting its agent first when needed (#7237):
 * one listed while its agent is offline has only its kept look. The agent
 * connects the way every "Connect agent" does (#7307): it unlocks the
 * credential store, asks for the password, and says why it failed. `null`
 * when the agent did not connect, or no longer has the definition (said in a
 * toast).
 */
export async function resolveAgentConnection(
  ref: AgentConnectionRef,
  connectAgent: ConnectAgent
): Promise<AgentDefinitionInfo | null> {
  const agentId = ref.agent.id;
  const connected =
    currentAgentsView().remoteAgents.find((a) => a.id === agentId)?.connectionState === "connected";
  if (!connected && !(await connectAgent(agentId))) return null;
  const known =
    ref.definition ??
    currentAgentsView().agentDefinitions[agentId]?.find((d) => d.id === ref.definitionId);
  if (known) return known;
  // Just connected: its definitions may still be on their way, so ask.
  try {
    const { connections } = await listAgentConnections(agentId);
    const definition = connections.find((d) => d.id === ref.definitionId);
    if (definition) return definition;
  } catch {
    // The connect's own refresh reports a failure to list.
    return null;
  }
  // toast-policy: explains-outcome — nothing opens, so the row says nothing
  toast.info(`${ref.details.name} is no longer saved on ${ref.agent.name}.`);
  return null;
}

/** Open a connection saved on an agent, connecting the agent first when needed. */
export async function openAgentConnection(
  ref: AgentConnectionRef,
  connectAgent: ConnectAgent
): Promise<void> {
  const definition = await resolveAgentConnection(ref, connectAgent);
  if (!definition) return;
  const store = useAppStore.getState();
  if (definition.persistent) {
    void store.startAndAttachAgentPersistentSession(ref.agent.id, definition);
  } else {
    openAgentDefinition(ref.agent.id, definition);
  }
}

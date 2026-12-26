import { useMemo } from "react";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { agentFavoriteCandidates, type AgentFavoriteCandidate } from "@/utils/connectionFavorites";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";

/** The remote agents and the connections saved on them. */
export interface AgentSources {
  remoteAgents: RemoteAgentDefinition[];
  /** Each agent's reported definitions, by agent id. */
  agentDefinitions: Readonly<Record<string, readonly AgentDefinitionInfo[]>>;
  /** The connections saved on the agents; empty while experimental features are off. */
  agentCandidates: AgentFavoriteCandidate[];
}

/**
 * The remote agents and the connections saved on them: one source for the
 * palette's "Toggle favorite…" (#7237) and root list (#8516), and the empty
 * window's connections (#9171). Remote agents are experimental, so the saved
 * agent connections are listed only while experimental features are on.
 */
export function useAgentSources(experimental: boolean): AgentSources {
  const { remoteAgents, agentDefinitions } = useProjectedAgents();
  const agentCandidates = useMemo(
    () => (experimental ? agentFavoriteCandidates(remoteAgents, agentDefinitions) : []),
    [experimental, remoteAgents, agentDefinitions]
  );
  return { remoteAgents, agentDefinitions, agentCandidates };
}

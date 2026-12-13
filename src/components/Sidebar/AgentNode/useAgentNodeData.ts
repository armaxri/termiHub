import { useMemo } from "react";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { AgentSessionInfo, AgentDefinitionInfo, AgentFolderInfo } from "@/services/api";
import { agentSessionLabels } from "../agentSessionLabels";
import { useAgentSessionTabs } from "../openAgentSessionTabs";
import { splitAgentSessions } from "../splitAgentSessions";

const EMPTY_SESSIONS: AgentSessionInfo[] = [];
const EMPTY_DEFINITIONS: AgentDefinitionInfo[] = [];
const EMPTY_FOLDERS: AgentFolderInfo[] = [];

/**
 * An agent's listed sessions (labelled, with their open tabs, split into live
 * and ended ones), saved definitions and folders.
 */
export function useAgentNodeData(agentId: string) {
  // This agent's live sessions, saved definitions and folders, sourced from the
  // authoritative `agents` region (#2226).
  const {
    agentSessions: projectedSessions,
    agentDefinitions: projectedDefinitions,
    agentFolders: projectedFolders,
  } = useProjectedAgents();
  const agentSessions = projectedSessions[agentId] ?? EMPTY_SESSIONS;
  // One label per listed session, numbered apart when titles repeat (#5953).
  // The update strip names the same sessions the list shows.
  const sessionLabels = useMemo(() => agentSessionLabels(agentSessions), [agentSessions]);
  const sessionNames = useMemo(() => [...sessionLabels.values()], [sessionLabels]);
  // The open tab each listed session is shown in (#5960).
  const { open: openSessionTabs, disconnected: disconnectedSessionTabs } = useAgentSessionTabs(
    agentId,
    agentSessions
  );
  // A session whose tab is disconnected is not active (#7484): it lists under
  // its own "Session ended" group, after the live ones.
  const sessionGroups = useMemo(
    () => splitAgentSessions(agentSessions, disconnectedSessionTabs),
    [agentSessions, disconnectedSessionTabs]
  );
  const agentDefinitions = projectedDefinitions[agentId] ?? EMPTY_DEFINITIONS;
  const agentFolders = projectedFolders[agentId] ?? EMPTY_FOLDERS;

  return {
    agentSessions,
    sessionLabels,
    sessionNames,
    openSessionTabs,
    sessionGroups,
    agentDefinitions,
    agentFolders,
  };
}

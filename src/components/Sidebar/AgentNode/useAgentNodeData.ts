import { useMemo } from "react";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { AgentSessionInfo, AgentDefinitionInfo, AgentFolderInfo } from "@/services/api";
import { agentSessionLabels } from "../agentSessionLabels";
import { useAgentSessionTabs } from "../openAgentSessionTabs";
import { splitAgentSessions } from "../splitAgentSessions";
import { exitedAgentSessions } from "../exitedAgentSessions";
import { useExitedPersistentConnections } from "@/components/Terminal/processExitedTabs";
import { useTerminalTabStatusMaps } from "@/components/Terminal/useTerminalTabStatusMaps";
import { deriveTabStatus, type TabStatus } from "@/utils/tabStatus";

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
  const { open: liveSessionTabs, disconnected: disconnectedSessionTabs } = useAgentSessionTabs(
    agentId,
    agentSessions
  );
  // A session whose process exited is not active either (#7495). The tab's
  // "Process exited" mark reads the same state, so tab and row agree.
  const exitedPersistent = useExitedPersistentConnections();
  const exited = useMemo(
    () => exitedAgentSessions(agentId, agentSessions, exitedPersistent),
    [agentId, agentSessions, exitedPersistent]
  );
  // The exited tab still shows the session: its row brings that tab forward.
  const openSessionTabs = useMemo(() => {
    if (exited.tabs.size === 0) return liveSessionTabs;
    const open = new Map(liveSessionTabs);
    for (const [sessionId, tabId] of exited.tabs)
      if (!open.has(sessionId)) open.set(sessionId, tabId);
    return open;
  }, [liveSessionTabs, exited]);
  // A session whose tab is disconnected (#7484) or whose process exited
  // (#7495) lists under the "Session ended" group, after the live ones.
  const sessionGroups = useMemo(
    () => splitAgentSessions(agentSessions, disconnectedSessionTabs, exited.ids),
    [agentSessions, disconnectedSessionTabs, exited]
  );
  // The status mark each open session's tab shows (#7498): its row draws the
  // same mark, so a tab waiting for its serial device spins on its row too.
  const { maps: statusMaps } = useTerminalTabStatusMaps();
  const openSessionStatuses = useMemo(() => {
    const statuses = new Map<string, TabStatus>();
    for (const [sessionId, tabId] of openSessionTabs)
      statuses.set(sessionId, deriveTabStatus(statusMaps, tabId));
    return statuses;
  }, [openSessionTabs, statusMaps]);
  const agentDefinitions = projectedDefinitions[agentId] ?? EMPTY_DEFINITIONS;
  const agentFolders = projectedFolders[agentId] ?? EMPTY_FOLDERS;

  return {
    agentSessions,
    sessionLabels,
    sessionNames,
    openSessionTabs,
    openSessionStatuses,
    sessionGroups,
    agentDefinitions,
    agentFolders,
  };
}

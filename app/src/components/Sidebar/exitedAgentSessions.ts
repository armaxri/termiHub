import type { AgentSessionInfo } from "@/services/api";

/** An agent's sessions whose process exited (#7495). */
export interface ExitedAgentSessions {
  /** The exited sessions' ids. */
  ids: ReadonlySet<string>;
  /** The open tab that shows each exited session's end, by session id. */
  tabs: ReadonlyMap<string, string>;
}

/**
 * The sessions of `agentId` whose process exited (#7495): the ones the agent
 * itself reports `exited`, and the persistent ones whose tab shows a process
 * exit. A persistent session is keyed `agentId:definitionId`, the id its tab
 * carries, so `exitedPersistent` (persistent connection id → the tab showing
 * the exit) finds it by the definition the session was created from.
 */
export function exitedAgentSessions(
  agentId: string,
  sessions: readonly AgentSessionInfo[],
  exitedPersistent: ReadonlyMap<string, string>
): ExitedAgentSessions {
  const ids = new Set<string>();
  const tabs = new Map<string, string>();
  for (const session of sessions) {
    const tabId = session.definitionId
      ? exitedPersistent.get(`${agentId}:${session.definitionId}`)
      : undefined;
    if (tabId) tabs.set(session.sessionId, tabId);
    if (tabId || session.status === "exited") ids.add(session.sessionId);
  }
  return { ids, tabs };
}

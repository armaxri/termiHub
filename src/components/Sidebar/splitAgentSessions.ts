import type { AgentSessionInfo } from "@/services/api";

/** An agent's sessions, split as the sidebar lists them (#7484). */
export interface AgentSessionGroups {
  /** Sessions listed under "Active sessions". */
  live: AgentSessionInfo[];
  /** Sessions whose tab is disconnected, listed under "Session ended". */
  disconnected: AgentSessionInfo[];
  /** Both, in the order the rows render: live first, then disconnected. */
  ordered: AgentSessionInfo[];
}

const NONE: AgentSessionInfo[] = [];

/**
 * Split an agent's sessions into the live ones and the ones a disconnected tab
 * shows (#7484), so "Active sessions" lists only sessions that are in use. A
 * session with no disconnected tab — open in a live tab or in none — stays
 * live. Returns the input array itself as `live` and `ordered` when no session
 * is disconnected, so memoised rows keep their props.
 */
export function splitAgentSessions(
  sessions: AgentSessionInfo[],
  disconnectedIds: ReadonlySet<string>
): AgentSessionGroups {
  if (disconnectedIds.size === 0) return { live: sessions, disconnected: NONE, ordered: sessions };
  const live: AgentSessionInfo[] = [];
  const disconnected: AgentSessionInfo[] = [];
  for (const session of sessions) {
    (disconnectedIds.has(session.sessionId) ? disconnected : live).push(session);
  }
  return { live, disconnected, ordered: [...live, ...disconnected] };
}

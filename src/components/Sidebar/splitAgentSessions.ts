import type { AgentSessionInfo } from "@/services/api";

/** An agent's sessions, split as the sidebar lists them (#7484, #7495). */
export interface AgentSessionGroups {
  /** Sessions listed under "Active sessions". */
  live: AgentSessionInfo[];
  /** Sessions whose tab is disconnected, listed under "Session ended". */
  disconnected: AgentSessionInfo[];
  /** Sessions whose process exited, listed under "Session ended" too (#7495). */
  exited: AgentSessionInfo[];
  /** All of them, in the order the rows render: live, disconnected, exited. */
  ordered: AgentSessionInfo[];
}

const NONE: AgentSessionInfo[] = [];
const NO_IDS: ReadonlySet<string> = new Set();

/**
 * Split an agent's sessions into the live ones, the ones a disconnected tab
 * shows (#7484) and the ones whose process exited (#7495), so "Active
 * sessions" lists only sessions that run. An exited session is exited even
 * when its tab is also disconnected: there is nothing left to reconnect to.
 * Returns the input array itself as `live` and `ordered` when no session
 * ended, so memoised rows keep their props.
 */
export function splitAgentSessions(
  sessions: AgentSessionInfo[],
  disconnectedIds: ReadonlySet<string>,
  exitedIds: ReadonlySet<string> = NO_IDS
): AgentSessionGroups {
  if (disconnectedIds.size === 0 && exitedIds.size === 0) {
    return { live: sessions, disconnected: NONE, exited: NONE, ordered: sessions };
  }
  const live: AgentSessionInfo[] = [];
  const disconnected: AgentSessionInfo[] = [];
  const exited: AgentSessionInfo[] = [];
  for (const session of sessions) {
    if (exitedIds.has(session.sessionId)) exited.push(session);
    else if (disconnectedIds.has(session.sessionId)) disconnected.push(session);
    else live.push(session);
  }
  return { live, disconnected, exited, ordered: [...live, ...disconnected, ...exited] };
}

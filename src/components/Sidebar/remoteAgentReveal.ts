/**
 * "Show this agent" requests from the connection editor to the sidebar (#5851).
 *
 * After the editor creates or saves a remote agent, the Remote agents section
 * may be collapsed at the bottom of the sidebar (R-081). The editor asks the
 * sidebar to reveal the agent; the sidebar expands the section and scrolls the
 * agent's row into view once it renders. UI-only, nothing is persisted.
 *
 * The status-bar agents chip and the lost-agent toast ask too (#7128), often
 * while another view shows: a request nobody listens to yet waits for the
 * Connections view to mount and subscribe.
 */

type RevealListener = (agentId: string) => void;

const listeners = new Set<RevealListener>();
/** A request made while no sidebar listened, for the next one that does. */
let pending: string | null = null;

/** Ask the sidebar to expand Remote agents and scroll to `agentId`. */
export function requestRemoteAgentReveal(agentId: string): void {
  if (listeners.size === 0) {
    pending = agentId;
    return;
  }
  for (const listener of listeners) listener(agentId);
}

/** Listen for reveal requests; returns the unsubscribe function. */
export function subscribeRemoteAgentReveal(listener: RevealListener): () => void {
  listeners.add(listener);
  if (pending !== null) {
    const agentId = pending;
    pending = null;
    listener(agentId);
  }
  return () => {
    listeners.delete(listener);
  };
}

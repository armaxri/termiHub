/**
 * Turn an agent's placeholder tabs into live sessions whenever the agent is
 * connected (#9386), however it got there: the tab's own Retry, the agent's
 * row in the sidebar, an automatic reconnect, or a connection definition that
 * appears on an agent that is already connected. Before this only the tab's own
 * button converted them, so a sidebar reconnect left them saying the agent was
 * unavailable next to its green row.
 */
import { currentAgentsView, onAgentsView, type AgentsView } from "./agentsBridge";

/**
 * Run `resolve` for every connected agent now and on every agents view change.
 * `resolve` must be a no-op for an agent without convertible tabs. Returns the
 * unsubscribe.
 */
export function wireAgentErrorTabResolver(resolve: (agentId: string) => void): () => void {
  const run = (view: AgentsView) => {
    for (const agent of view.remoteAgents) {
      if (agent.connectionState === "connected") resolve(agent.id);
    }
  };
  run(currentAgentsView());
  return onAgentsView(run);
}

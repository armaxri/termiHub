/**
 * Ending the session of an ad-hoc agent tab that is closing (#7410).
 *
 * The tab closes either way. When the agent refuses the `connection.close` or
 * never answers it, the session may still run on the host: the user is told so
 * and pointed to the agent's Active sessions, where it is listed (the list is
 * refreshed whatever the outcome) and can be stopped or attached again.
 */

import { closeTerminal } from "@/services/api";
import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { currentAgentsView } from "@/store/agentsBridge";
import { frontendWarn } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";

/** The agent as the sidebar lists it, if it does. */
function findAgent(agentId: string) {
  return currentAgentsView()?.remoteAgents.find((a) => a.id === agentId);
}

/**
 * Close `sessionId` on `agentId` for a closing tab; resolves once the agent's
 * session list was asked to refresh. Never rejects.
 */
export async function closeAgentTabSession(sessionId: string, agentId: string): Promise<void> {
  try {
    await closeTerminal(sessionId);
  } catch (err) {
    const agent = findAgent(agentId);
    frontendWarn("terminal", `close agent session ${sessionId} on teardown: ${errorMessage(err)}`);
    toast.failure({
      title: `Couldn't end the session on ${agent?.name ?? "the agent"}`,
      reason: err,
      next: "It may still be running there. Stop it under the agent's Active sessions.",
      testId: "agent-tab-close-failed",
    });
    // An agent that is not connected lists its sessions once it reconnects;
    // asking now would only add a second failure toast.
    if (agent?.connectionState !== "connected") return;
  }
  // The ended session leaves its agent's list (#5907); one that may still run
  // shows up there.
  await useAppStore.getState().refreshAgentSessions(agentId);
}

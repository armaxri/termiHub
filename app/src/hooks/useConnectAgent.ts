import { useCallback } from "react";
import { toast } from "@/components/ui";
import { agentFailureReason } from "@/components/Sidebar/agentFailureReason";
import { useAppStore } from "@/store/appStore";
import { sidebarShown } from "@/store/slices/uiChromeSlice";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import type { RemoteAgentDefinition } from "@/types/connection";
import { classifyAgentError } from "@/utils/classifyAgentError";
import { connectAgentWithCredentials } from "@/utils/connectAgent";
import { connectFailureTitle } from "@/utils/failureTitles";

/** Find a rendered element by its exact `data-testid`, without CSS escaping. */
function findByTestId(testId: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
    (el) => el.getAttribute("data-testid") === testId
  );
}

/**
 * Show the agent's row (#6591): open the Connections sidebar if another view
 * (or none) shows, then scroll the agent's header into view and focus it, so
 * its reason and next steps are right there. Deferred two frames so the
 * sidebar has rendered the row.
 */
export function revealAgentRow(agentId: string): void {
  const state = useAppStore.getState();
  // setSidebarView toggles an open view closed, so only call it to open one;
  // in a narrow window it opens the drawer (#8770).
  if (state.sidebarView !== "connections" || !sidebarShown(state))
    state.setSidebarView("connections");
  const run = () => {
    const header = findByTestId(`agent-header-${agentId}`);
    header?.scrollIntoView?.({ block: "nearest" });
    header?.focus();
  };
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => requestAnimationFrame(run));
  } else run();
}

/** The toast id of an agent's connect failure: a failed Retry replaces it in place. */
export function connectFailureToastId(agentId: string): string {
  return `agent-connect-failure-${agentId}`;
}

/**
 * "Connect agent" away from the agent's own row (#6063): asks for what it needs
 * and says why it failed, in the row's words, with Retry as the action and the
 * link Show agent to go to the row and its next steps (#6591, #9226). What
 * waits for the agent goes on by itself. Resolves `true` once the agent
 * connected, `false` when it did not (the user declined a prompt, or the
 * connect failed and toasted) (#7249).
 */
export function useConnectAgent(): (agentId: string) => Promise<boolean> {
  const { remoteAgents } = useProjectedAgents();
  const connectDefinition = useConnectAgentDefinition();
  return useCallback(
    async (agentId) => {
      const agent = remoteAgents.find((a) => a.id === agentId);
      if (!agent) return false;
      return connectDefinition(agent);
    },
    [remoteAgents, connectDefinition]
  );
}

/**
 * {@link useConnectAgent} for an agent the caller holds: the connection editor's
 * Save and connect (#9358) connects the agent it just saved, before the sidebar
 * has rendered it.
 */
export function useConnectAgentDefinition(): (agent: RemoteAgentDefinition) => Promise<boolean> {
  const requestPassword = useAppStore((s) => s.requestPassword);
  const connectRemoteAgent = useAppStore((s) => s.connectRemoteAgent);
  return useCallback(
    async (agent) => {
      const attempt = async (): Promise<boolean> => {
        try {
          const connected = await connectAgentWithCredentials(agent, {
            requestPassword,
            connectRemoteAgent,
          });
          if (connected) toast.dismiss(connectFailureToastId(agent.id));
          return connected;
        } catch (err) {
          // The agent's own row is in another sidebar view: the link goes there.
          toast.failure({
            id: connectFailureToastId(agent.id),
            title: connectFailureTitle(agent.name),
            reason: agentFailureReason(classifyAgentError(err), agent.config.host).text,
            retry: () => void attempt(),
            retryTestId: `agent-connect-retry-${agent.id}`,
            link: {
              label: "Show agent",
              onClick: () => revealAgentRow(agent.id),
              testId: `agent-connect-show-${agent.id}`,
            },
          });
          return false;
        }
      };
      return attempt();
    },
    [requestPassword, connectRemoteAgent]
  );
}

import { useCallback } from "react";
import { toast } from "@/components/ui";
import {
  agentFailureReason,
  agentFailureStepLabel,
  agentFailureSteps,
} from "@/components/Sidebar/agentFailureReason";
import { useAppStore } from "@/store/appStore";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import type { RemoteAgentDefinition } from "@/types/connection";
import { classifyAgentError, type ClassifiedAgentError } from "@/utils/classifyAgentError";
import { connectAgentWithCredentials } from "@/utils/connectAgent";
import { connectFailureTitle } from "@/utils/failureTitles";
import { showRemoteAgent } from "@/components/Sidebar/showRemoteAgent";

/** Find a rendered element by its exact `data-testid`, without CSS escaping. */
function findByTestId(testId: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
    (el) => el.getAttribute("data-testid") === testId
  );
}

/**
 * Show the agent's row (#6591): open the Connections sidebar if it is hidden or
 * another view shows, then scroll the agent's header into view and focus it, so
 * its reason and next steps are right there. Deferred two frames so the
 * sidebar has rendered the row.
 */
export function revealAgentRow(agentId: string): void {
  // A hidden sidebar shows again, Remote agents expands to the row (#10133),
  // and in a narrow window the drawer opens (#8770).
  showRemoteAgent(agentId);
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

/** What a connect-failure toast's recovery runs: connect again, or ask for the secret again. */
export interface AgentConnectFailureRecovery {
  /** Connect again, as before. */
  retry: () => void;
  /** Connect again, asking for the password or passphrase even when one is saved (#10131). */
  signInAgain: () => void;
}

/**
 * The one toast of a failed agent connect (#10133), for every place that
 * connects an agent (the agent's row while the row is off screen, the palette,
 * Favorites, the connection editor): the agent's name, the row's sentence, the
 * row's leading recovery as the action, Sign in again… when a new secret can
 * help, else Retry (#9226, #10131), and the link Show agent to the row and its
 * other steps (#6591). A repeat failure replaces it in place.
 */
export function toastAgentConnectFailure(
  agent: RemoteAgentDefinition,
  error: ClassifiedAgentError,
  recovery: AgentConnectFailureRecovery
): void {
  const signInAgain = agentFailureSteps(error).includes("sign-in-again");
  toast.failure({
    id: connectFailureToastId(agent.id),
    title: connectFailureTitle(agent.name),
    reason: agentFailureReason(error, agent.config.host).text,
    ...(signInAgain
      ? {
          action: {
            label: agentFailureStepLabel("sign-in-again"),
            onClick: recovery.signInAgain,
            testId: `agent-connect-sign-in-again-${agent.id}`,
          },
        }
      : { retry: recovery.retry, retryTestId: `agent-connect-retry-${agent.id}` }),
    // The agent's own row may be in another sidebar view: the link goes there.
    link: {
      label: "Show agent",
      onClick: () => revealAgentRow(agent.id),
      testId: `agent-connect-show-${agent.id}`,
    },
  });
}

/**
 * "Connect agent" away from the agent's own row (#6063): asks for what it needs
 * and says why it failed with {@link toastAgentConnectFailure}: the row's words,
 * Retry (or Sign in again…) as the action and the link Show agent to go to the
 * row and its next steps (#6591, #9226). What waits for the agent goes on by
 * itself. Resolves `true` once the agent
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

/** What the editor's Save and connect knows beyond the saved agent. */
export interface ConnectAgentDefinitionOptions {
  /** The passphrase of a key generated in the editor (#10069). */
  knownKeyPassphrase?: string;
}

/**
 * {@link useConnectAgent} for an agent the caller holds: the connection editor's
 * Save and connect (#9358) connects the agent it just saved, before the sidebar
 * has rendered it.
 */
export function useConnectAgentDefinition(): (
  agent: RemoteAgentDefinition,
  options?: ConnectAgentDefinitionOptions
) => Promise<boolean> {
  const requestPassword = useAppStore((s) => s.requestPassword);
  const connectRemoteAgent = useAppStore((s) => s.connectRemoteAgent);
  return useCallback(
    async (agent, options) => {
      const attempt = async (reenter = false): Promise<boolean> => {
        try {
          const connected = await connectAgentWithCredentials(agent, {
            requestPassword,
            connectRemoteAgent,
            knownKeyPassphrase: options?.knownKeyPassphrase,
            ...(reenter ? { reenter } : {}),
          });
          if (connected) toast.dismiss(connectFailureToastId(agent.id));
          return connected;
        } catch (err) {
          toastAgentConnectFailure(agent, classifyAgentError(err, agent.config), {
            retry: () => void attempt(),
            signInAgain: () => void attempt(true),
          });
          return false;
        }
      };
      return attempt();
    },
    [requestPassword, connectRemoteAgent]
  );
}

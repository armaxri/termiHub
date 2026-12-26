import { RemoteAgentDefinition } from "@/types/connection";
import { connectionStateWord } from "@/utils/connectionStateCopy";
import type { AgentRowPresentation } from "./agentRowPresentation";

/** Props of {@link AgentNodeIdleHint}. */
export interface AgentNodeIdleHintProps {
  agent: RemoteAgentDefinition;
  /** The inline action the not-connected row offers (#5621). */
  action: AgentRowPresentation["action"];
  /** The reason line already offers Set up agent (#6721). */
  reasonOffersSetup: boolean;
  openSetupDialog: (mode?: "setup" | "update") => void;
}

/**
 * What the hint says, for the agent row's description (#9354), `undefined`
 * where it shows none: the hint itself is hidden from assistive tech.
 */
export function agentIdleHintText({
  agent,
  action,
  reasonOffersSetup,
}: Pick<AgentNodeIdleHintProps, "agent" | "action" | "reasonOffersSetup">): string | undefined {
  if (action === "installing") return `Installing the agent on ${agent.config.host}…`;
  if (action === "setup") {
    return reasonOffersSetup
      ? undefined
      : `The agent is not installed on ${agent.config.host} yet.`;
  }
  return `${connectionStateWord("notConnected")}.`;
}

/**
 * What an expanded agent that is not connected shows in place of its tree:
 * that the agent installs, that it is not installed yet, or that it is not
 * connected. It stands in the agent's group of the Remote agents tree, which
 * owns only tree items (#9354): hidden from assistive tech, its Set up agent
 * pointer-only. The row says it ({@link agentIdleHintText}); its menu has Set
 * up agent….
 */
export function AgentNodeIdleHint({
  agent,
  action,
  reasonOffersSetup,
  openSetupDialog,
}: AgentNodeIdleHintProps) {
  const text = agentIdleHintText({ agent, action, reasonOffersSetup });
  return action === "installing" ? (
    <p className="agent-node__hint" aria-hidden="true" data-testid={`agent-empty-${agent.id}`}>
      {text}
    </p>
  ) : action === "setup" ? (
    // No agent on the host yet (#5851): name the host and the next step.
    // The reason line above already says it with its own Set up agent
    // (#6721), so say it once: this line only stands in without one
    // (#7262).
    reasonOffersSetup ? null : (
      <p className="agent-node__hint" aria-hidden="true" data-testid={`agent-empty-${agent.id}`}>
        {text}{" "}
        <button
          type="button"
          className="agent-node__link"
          tabIndex={-1}
          onClick={() => openSetupDialog()}
          data-testid={`agent-empty-setup-${agent.id}`}
        >
          Set up agent
        </button>
      </p>
    )
  ) : (
    // One connect affordance (#5980): the row's own Connect action.
    // A second "Connect" link here made the expanded row differ from
    // the collapsed one for the same state.
    <p className="agent-node__hint" aria-hidden="true" data-testid={`agent-empty-${agent.id}`}>
      {text}
    </p>
  );
}

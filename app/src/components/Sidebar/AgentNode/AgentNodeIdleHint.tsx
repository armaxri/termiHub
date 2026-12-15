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
 * What an expanded agent that is not connected shows in place of its tree:
 * that the agent installs, that it is not installed yet, or that it is not
 * connected.
 */
export function AgentNodeIdleHint({
  agent,
  action,
  reasonOffersSetup,
  openSetupDialog,
}: AgentNodeIdleHintProps) {
  return action === "installing" ? (
    <p
      className="agent-node__hint"
      style={{ paddingLeft: 32 }}
      data-testid={`agent-empty-${agent.id}`}
    >
      Installing the agent on {agent.config.host}…
    </p>
  ) : action === "setup" ? (
    // No agent on the host yet (#5851): name the host and the next step.
    // The reason line above already says it with its own Set up agent
    // (#6721), so say it once: this line only stands in without one
    // (#7262).
    reasonOffersSetup ? null : (
      <p
        className="agent-node__hint"
        style={{ paddingLeft: 32 }}
        data-testid={`agent-empty-${agent.id}`}
      >
        The agent is not installed on {agent.config.host} yet.{" "}
        <button
          type="button"
          className="agent-node__link"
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
    <p
      className="agent-node__hint"
      style={{ paddingLeft: 32 }}
      data-testid={`agent-empty-${agent.id}`}
    >
      {`${connectionStateWord("notConnected")}.`}
    </p>
  );
}

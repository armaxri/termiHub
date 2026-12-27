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
  /**
   * The names of the saved rows an active search matched on this agent
   * (#9468). Its tree shows only while it is connected, so the hint names
   * them and says how to open them, instead of a bare header under a count
   * that includes them.
   */
  matchNames?: readonly string[];
  /** Connect (or reconnect) the agent: the matches' way open. */
  onConnect?: () => void;
}

/** How many matched names the hint spells out before "and N more". */
const SHOWN_MATCH_NAMES = 5;

/** "a, b and 2 more": the matched names, at most {@link SHOWN_MATCH_NAMES}. */
function matchNameList(names: readonly string[]): string {
  const shown = names.slice(0, SHOWN_MATCH_NAMES).join(", ");
  const rest = names.length - SHOWN_MATCH_NAMES;
  return rest > 0 ? `${shown} and ${rest} more` : shown;
}

/**
 * What an expanded agent that is not connected shows in place of its tree:
 * that the agent installs, that it is not installed yet, or that it is not
 * connected. Under a search it names the matches it holds and how to open
 * them (#9468).
 */
export function AgentNodeIdleHint({
  agent,
  action,
  reasonOffersSetup,
  openSetupDialog,
  matchNames,
  onConnect,
}: AgentNodeIdleHintProps) {
  if (matchNames && matchNames.length > 0) {
    const label = matchNames.length === 1 ? "Match" : "Matches";
    return (
      <p className="agent-node__hint" data-testid={`agent-offline-matches-${agent.id}`}>
        {`${label} on this agent: ${matchNameList(matchNames)}. `}
        {action === "installing" ? (
          "They open once the agent is installed."
        ) : action === "setup" ? (
          <>
            <button
              type="button"
              className="agent-node__link"
              onClick={() => openSetupDialog()}
              data-testid={`agent-offline-matches-setup-${agent.id}`}
            >
              Set up agent
            </button>
            {" to open them."}
          </>
        ) : action === "connect" || action === "reconnect" ? (
          <>
            <button
              type="button"
              className="agent-node__link"
              onClick={onConnect}
              data-testid={`agent-offline-matches-connect-${agent.id}`}
            >
              {action === "reconnect" ? "Reconnect" : "Connect"}
            </button>
            {" to open them."}
          </>
        ) : (
          "They open once the agent is connected."
        )}
      </p>
    );
  }
  return action === "installing" ? (
    <p className="agent-node__hint" data-testid={`agent-empty-${agent.id}`}>
      Installing the agent on {agent.config.host}…
    </p>
  ) : action === "setup" ? (
    // No agent on the host yet (#5851): name the host and the next step.
    // The reason line above already says it with its own Set up agent
    // (#6721), so say it once: this line only stands in without one
    // (#7262).
    reasonOffersSetup ? null : (
      <p className="agent-node__hint" data-testid={`agent-empty-${agent.id}`}>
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
    <p className="agent-node__hint" data-testid={`agent-empty-${agent.id}`}>
      {`${connectionStateWord("notConnected")}.`}
    </p>
  );
}

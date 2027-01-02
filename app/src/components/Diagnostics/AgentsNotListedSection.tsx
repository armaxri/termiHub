import { BreakableToken, Button, InlineStatus } from "@/components/ui";
import type { RemoteAgentDefinition } from "@/types/connection";

/** A saved agent whose crash reports and logs the export cannot fetch. */
export type NotListedAgent = Pick<RemoteAgentDefinition, "id" | "name" | "connectionState">;

/** A listing call that failed as a whole, and how to retry it. */
export interface AgentListingFailure {
  /** What was being listed: "crash reports" or "log files". */
  what: string;
  /** Why it failed. */
  reason: string;
  /** Lists it again. */
  onRetry: () => void;
  /** Test hook of its status and Retry: `<testId>` and `<testId>-retry`. */
  testId: string;
}

/** Props of {@link AgentsNotListedSection}. */
export interface AgentsNotListedSectionProps {
  /** Saved agents that are not connected, so nothing of theirs is listed. */
  agents: readonly NotListedAgent[];
  /** Listing calls that failed as a whole. */
  failures: readonly AgentListingFailure[];
  /** Connects an agent; the export lists its files once it is connected. */
  onConnect: (agentId: string) => void;
}

/**
 * What the export leaves out of the agents, and why (#9170): every saved agent
 * that is not connected, with Connect agent (the export lists its crash reports
 * and logs once it is connected), one that is still connecting, and a listing
 * that failed, with Retry. Renders nothing when every agent is listed.
 */
export function AgentsNotListedSection({
  agents,
  failures,
  onConnect,
}: AgentsNotListedSectionProps) {
  if (agents.length === 0 && failures.length === 0) return null;
  return (
    <section className="diagnostics__agents" data-testid="diagnostics-agents-not-listed">
      {failures.map((f) => (
        <div key={f.testId} className="diagnostics__status">
          <InlineStatus
            kind="error"
            role="alert"
            message={`Couldn't list the agents' ${f.what}: ${f.reason}`}
            testId={f.testId}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={f.onRetry}
            data-testid={`${f.testId}-retry`}
          >
            Retry
          </Button>
        </div>
      ))}
      {agents.length > 0 && (
        <>
          <p className="diagnostics__note">Not included from these agents:</p>
          <ul className="diagnostics__list">
            {agents.map((agent) => {
              const pending =
                agent.connectionState === "connecting" || agent.connectionState === "reconnecting";
              return (
                <li
                  key={agent.id}
                  className="diagnostics__row"
                  data-testid={`diagnostics-agent-not-listed-${agent.id}`}
                >
                  <span className="diagnostics__agent-state">
                    <BreakableToken className="diagnostics__agent-name" text={agent.name} />
                    <span className="diagnostics__meta">
                      {pending
                        ? "Connecting — its crash reports and logs are listed once it is connected"
                        : "Not connected — its crash reports and logs can't be fetched"}
                    </span>
                  </span>
                  {!pending && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => onConnect(agent.id)}
                      data-testid={`diagnostics-agent-connect-${agent.id}`}
                    >
                      Connect agent
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

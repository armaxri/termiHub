/**
 * The line a connected agent shows where its saved connections would be, when it
 * shows none (#7453): still loading, failed to load, or loaded and empty.
 */
import { Spinner } from "@/components/ui";
import type { AgentListLoad } from "@/store/agentListLoad";

/** Props for {@link AgentListEmptyHint}. */
export interface AgentListEmptyHintProps {
  /** The agent the line belongs to (test ids). */
  agentId: string;
  /** Where the agent's list stands since its latest connect; `undefined` = untracked. */
  load: AgentListLoad | undefined;
  /** A reconnecting agent cannot take a new connection yet, so it offers none (#7127). */
  isReconnecting: boolean;
  /** Open the editor for a new connection at the agent's root. */
  onNewConnection: () => void;
  /** Load the agent's list again after a failed load. */
  onRetry: () => void;
}

/**
 * "No connections yet." only after a load came back empty: while the list is on
 * its way the line says so quietly, with no New connection link, so a user does
 * not think their connections are gone or create duplicates (#7453).
 */
export function AgentListEmptyHint({
  agentId,
  load,
  isReconnecting,
  onNewConnection,
  onRetry,
}: AgentListEmptyHintProps) {
  if (load === "loading") {
    return (
      <p
        className="agent-node__hint agent-node__hint--loading"
        style={{ paddingLeft: 32 }}
        role="status"
        data-testid={`agent-loading-${agentId}`}
      >
        <Spinner size="xs" label={null} />
        Loading connections…
      </p>
    );
  }
  if (load === "failed") {
    return (
      <p
        className="agent-node__hint"
        style={{ paddingLeft: 32 }}
        data-testid={`agent-load-failed-${agentId}`}
      >
        Couldn&apos;t load connections.{" "}
        <button
          type="button"
          className="agent-node__link"
          onClick={onRetry}
          data-testid={`agent-load-retry-${agentId}`}
        >
          Retry
        </button>
      </p>
    );
  }
  // Empty state: the action as a link, not a right-click hint (R-013, #5851).
  return (
    <p
      className="agent-node__hint"
      style={{ paddingLeft: 32 }}
      data-testid={`agent-empty-${agentId}`}
    >
      No connections yet.
      {!isReconnecting && (
        <>
          {" "}
          <button
            type="button"
            className="agent-node__link"
            onClick={onNewConnection}
            data-testid={`agent-empty-new-connection-${agentId}`}
          >
            New connection
          </button>
        </>
      )}
    </p>
  );
}

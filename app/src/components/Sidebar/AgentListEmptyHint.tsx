/**
 * The line a connected agent shows where its saved connections would be, when it
 * shows none (#7453): still loading, failed to load, or loaded and empty.
 *
 * It stands in the agent's group of the Remote agents tree, which owns only
 * tree items (#9354): the line is hidden from assistive tech and its link and
 * Retry are pointer-only. The agent's row says the sentence in its description
 * ({@link agentListHintText}); its menu has New connection and Refresh.
 */
import { Spinner } from "@/components/ui";
import type { AgentListLoad } from "@/store/agentListLoad";
import { t } from "@/i18n/catalog";
import { RowReasonLine, type RowReason } from "./RowReasonLine";
import { UPDATE_AGENT_FIRST } from "./AgentNode/agentRowAction";

/** Props for {@link AgentListEmptyHint}. */
export interface AgentListEmptyHintProps {
  /** The agent the line belongs to (test ids). */
  agentId: string;
  /** Where the agent's list stands since its latest connect; `undefined` = untracked. */
  load: AgentListLoad | undefined;
  /** A reconnecting agent cannot take a new connection yet, so it offers none (#7127). */
  isReconnecting: boolean;
  /**
   * The agent needs an update before it works: like its menu's New connection, the
   * line offers none and says "Update the agent first" (#8268). Update agent is the
   * row's action.
   */
  updateRequired?: boolean;
  /** Open the editor for a new connection at the agent's root. */
  onNewConnection: () => void;
  /** Load the agent's list again after a failed load. */
  onRetry: () => void;
}

/** Why the agent's list is missing, as the sidebar's one failed-row line says it (#8524). */
const LOAD_FAILED: RowReason<"retry"> = {
  text: "Couldn't load connections.",
  steps: [{ id: "retry", label: t("connection.verb.retry") }],
  tone: "error",
};

/**
 * What the line says, for the agent row's description (#9354): the line itself
 * is hidden from assistive tech in the tree.
 */
export function agentListHintText({
  load,
  isReconnecting,
  updateRequired = false,
}: Pick<AgentListEmptyHintProps, "load" | "isReconnecting" | "updateRequired">): string {
  if (load === "loading") return LOADING;
  if (load === "failed") return LOAD_FAILED.text;
  return updateRequired && !isReconnecting ? `${EMPTY} ${UPDATE_AGENT_FIRST}.` : EMPTY;
}

const LOADING = "Loading connections…";
const EMPTY = "No connections yet.";

/**
 * "No connections yet." only after a load came back empty: while the list is on
 * its way the line says so quietly, with no New connection link, so a user does
 * not think their connections are gone or create duplicates (#7453).
 */
export function AgentListEmptyHint({
  agentId,
  load,
  isReconnecting,
  updateRequired = false,
  onNewConnection,
  onRetry,
}: AgentListEmptyHintProps) {
  if (load === "loading") {
    return (
      <p
        className="agent-node__hint agent-node__hint--loading"
        aria-hidden="true"
        data-testid={`agent-loading-${agentId}`}
      >
        <Spinner size="xs" label={null} />
        {LOADING}
      </p>
    );
  }
  if (load === "failed") {
    // A failure, so the one failed-row line with Retry as its step (#8524).
    return (
      <RowReasonLine
        reason={LOAD_FAILED}
        onStep={() => onRetry()}
        // In the agent's tree group: its row says it, its menu has Refresh.
        inTree
        testId={`agent-load-failed-${agentId}`}
        stepsTestId={`agent-load-failed-steps-${agentId}`}
        stepTestId={() => `agent-load-retry-${agentId}`}
      />
    );
  }
  // Empty state: the action as a link, not a right-click hint (#5851).
  return (
    <p className="agent-node__hint" aria-hidden="true" data-testid={`agent-empty-${agentId}`}>
      {EMPTY}
      {updateRequired && !isReconnecting && <> {UPDATE_AGENT_FIRST}.</>}
      {!isReconnecting && !updateRequired && (
        <>
          {" "}
          <button
            type="button"
            className="agent-node__link"
            // Pointer-only in the tree: the row's menu has New connection.
            tabIndex={-1}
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

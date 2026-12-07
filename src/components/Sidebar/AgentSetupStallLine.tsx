import { useCallback } from "react";
import { cancelAgentSetup, closeTerminal } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { getComposedLayout } from "@/store/layoutHelpers";
import { useAgentSetupStatus, type AgentSetupTab } from "@/store/agentSetupStatus";
import { findLeafByTab } from "@/utils/panelTree";
import { toast } from "@/components/ui";
import { errorMessage } from "@/utils/errorMessage";

/** Props for {@link AgentSetupStallLine}. */
export interface AgentSetupStallLineProps {
  /** The agent whose setup has gone quiet (its test ids carry it). */
  agentId: string;
  /** The agent's host, as the sentence names it. */
  host: string;
  /** How long the setup has gone without a step, as `m:ss`. */
  quietFor: string;
}

/** The agent's newest setup tab and its id, if it has one. */
function newestSetupTab(
  tabs: Record<string, AgentSetupTab>,
  agentId: string
): [string, AgentSetupTab] | undefined {
  return Object.entries(tabs)
    .filter(([, tab]) => tab.agentId === agentId)
    .pop();
}

/**
 * A setup that has sent no step for a while (#6692), under its agent row: it
 * says so and offers the ways out, so a hang on the host (#6689) no longer
 * leaves a busy dot that spins forever. **Show setup** brings the setup's
 * terminal tab to the front, where its output says where it stopped.
 * **Cancel setup** stops it: it cancels the backend's part, ends the setup's
 * terminal session and puts the row back to what it offered before.
 */
export function AgentSetupStallLine({ agentId, host, quietFor }: AgentSetupStallLineProps) {
  const tabs = useAgentSetupStatus((s) => s.tabs);
  const stopSetup = useAgentSetupStatus((s) => s.stopSetup);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const setupTab = newestSetupTab(tabs, agentId);
  const tabId = setupTab?.[0];
  const sessionId = setupTab?.[1].sessionId;

  const leafOfTab = useCallback(
    (id: string) => findLeafByTab(getComposedLayout(useAppStore.getState()).rootPanel, id),
    []
  );
  const canShow = tabId !== undefined && leafOfTab(tabId) !== null;

  const handleShow = useCallback(() => {
    if (tabId === undefined) return;
    const leaf = leafOfTab(tabId);
    if (leaf) setActiveTab(tabId, leaf.id);
  }, [tabId, leafOfTab, setActiveTab]);

  const handleCancel = useCallback(async () => {
    stopSetup(agentId);
    const results = await Promise.allSettled([
      cancelAgentSetup(agentId),
      sessionId ? closeTerminal(sessionId, true) : Promise.resolve(),
    ]);
    const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failed) toast.error(`Could not stop the agent setup: ${errorMessage(failed.reason)}`);
  }, [agentId, sessionId, stopSetup]);

  return (
    <p
      className="agent-node__hint agent-node__reason service-row__reason"
      data-state="running"
      role="status"
      data-testid={`agent-setup-stalled-${agentId}`}
    >
      {`No progress from the setup on ${host} for ${quietFor}. It may be stuck.`}
      <span className="agent-node__steps">
        {canShow && (
          <span className="service-row__step">
            <button
              type="button"
              className="service-row__next"
              onClick={handleShow}
              data-testid={`agent-setup-stalled-show-${agentId}`}
            >
              Show setup
            </button>
          </span>
        )}
        <span className="service-row__step">
          {canShow && (
            <span className="agent-node__step-sep" aria-hidden="true">
              {" · "}
            </span>
          )}
          <button
            type="button"
            className="service-row__next"
            onClick={() => void handleCancel()}
            data-testid={`agent-setup-stalled-cancel-${agentId}`}
          >
            Cancel setup
          </button>
        </span>
      </span>
    </p>
  );
}

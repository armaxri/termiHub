import { useCallback } from "react";
import { cancelAgentSetup, closeTerminal } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { getComposedLayout } from "@/store/layoutHelpers";
import { useAgentSetupStatus, type AgentSetupTab } from "@/store/agentSetupStatus";
import { findLeafByTab } from "@/utils/panelTree";
import { toast } from "@/components/ui";
import { RowReasonSteps, type RowReasonStep } from "./RowReasonLine";

type StallStepId = "show" | "cancel";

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
    if (failed) toast.failure({ title: `Couldn't stop the agent setup`, reason: failed.reason });
  }, [agentId, sessionId, stopSetup]);

  const steps: RowReasonStep<StallStepId>[] = [
    ...(canShow ? [{ id: "show" as const, label: "Show setup" }] : []),
    { id: "cancel", label: "Cancel setup" },
  ];

  return (
    <p
      className="agent-node__hint agent-node__reason service-row__reason"
      data-state="running"
      role="status"
      data-testid={`agent-setup-stalled-${agentId}`}
    >
      {`No progress from the setup on ${host} for ${quietFor}. It may be stuck.`}
      <RowReasonSteps
        steps={steps}
        onStep={(step) => (step === "show" ? handleShow() : void handleCancel())}
        stepTestId={(step) => `agent-setup-stalled-${step}-${agentId}`}
      />
    </p>
  );
}

import { useCallback } from "react";
import { cancelAgentSetup, closeTerminal } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { getComposedLayout } from "@/store/layoutHelpers";
import { useAgentSetupStatus, type AgentSetupTab } from "@/store/agentSetupStatus";
import { findLeafByTab } from "@/utils/panelTree";
import { toast } from "@/components/ui";
import { RowReasonSteps, type RowReasonStep } from "./RowReasonLine";

/** A stalled setup's step: Show setup or Cancel setup. */
export type AgentSetupStallStepId = "show" | "cancel";

/** The agent's newest setup tab and its id, if it has one. */
function newestSetupTab(
  tabs: Record<string, AgentSetupTab>,
  agentId: string
): [string, AgentSetupTab] | undefined {
  return Object.entries(tabs)
    .filter(([, tab]) => tab.agentId === agentId)
    .pop();
}

/** What a stalled setup's line says, also its agent row's description (#9354). */
export function agentSetupStallText(host: string, quietFor: string): string {
  return `No progress from the setup on ${host} for ${quietFor}. It may be stuck.`;
}

/** A stalled setup's steps and how to take them: its line's and its row menu's. */
export interface AgentSetupStallSteps {
  steps: RowReasonStep<AgentSetupStallStepId>[];
  onStep: (step: AgentSetupStallStepId) => void;
}

/**
 * The ways out of a stalled setup (#6692). **Show setup** brings the setup's
 * terminal tab to the front, where its output says where it stopped.
 * **Cancel setup** stops it: it cancels the backend's part, ends the setup's
 * terminal session and puts the row back to what it offered before. The line
 * offers them to the pointer and the agent row's menu to the keyboard (#9354).
 */
export function useAgentSetupStallSteps(agentId: string): AgentSetupStallSteps {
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

  const steps: RowReasonStep<AgentSetupStallStepId>[] = [
    ...(canShow ? [{ id: "show" as const, label: "Show setup" }] : []),
    { id: "cancel", label: "Cancel setup" },
  ];
  const onStep = useCallback(
    (step: AgentSetupStallStepId) => (step === "show" ? handleShow() : void handleCancel()),
    [handleShow, handleCancel]
  );
  return { steps, onStep };
}

/** Props for {@link AgentSetupStallLine}. */
export interface AgentSetupStallLineProps {
  /** The agent whose setup has gone quiet (its test ids carry it). */
  agentId: string;
  /** The agent's host, as the sentence names it. */
  host: string;
  /** How long the setup has gone without a step, as `m:ss`. */
  quietFor: string;
  /** Its ways out ({@link useAgentSetupStallSteps}). */
  stall: AgentSetupStallSteps;
}

/**
 * A setup that has sent no step for a while (#6692), under its agent row: it
 * says so and offers the ways out ({@link useAgentSetupStallSteps}), so a hang
 * on the host (#6689) no longer leaves a busy dot that spins forever.
 *
 * It stands in the Remote agents tree, which owns only tree items (#9354):
 * hidden from assistive tech, its steps pointer-only. The agent's row says the
 * sentence in its description and its menu lists the steps.
 */
export function AgentSetupStallLine({ agentId, host, quietFor, stall }: AgentSetupStallLineProps) {
  return (
    <p
      className="agent-node__hint agent-node__reason service-row__reason"
      data-state="running"
      aria-hidden="true"
      data-testid={`agent-setup-stalled-${agentId}`}
    >
      {agentSetupStallText(host, quietFor)}
      <RowReasonSteps
        steps={stall.steps}
        onStep={stall.onStep}
        tabbable={false}
        stepTestId={(step) => `agent-setup-stalled-${step}-${agentId}`}
      />
    </p>
  );
}

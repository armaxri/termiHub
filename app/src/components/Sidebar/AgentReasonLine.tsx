import type { AgentFailureReason, AgentFailureStepId } from "./agentFailureReason";
import { RowReasonLine } from "./RowReasonLine";

/** Props for {@link AgentReasonLine}. */
export interface AgentReasonLineProps {
  /** The agent whose last connect failed (its test ids carry it). */
  agentId: string;
  /** What the row says about the failure. */
  reason: AgentFailureReason;
  /** Take one of the reason's next steps. */
  onStep: (step: AgentFailureStepId) => void;
}

/**
 * Why an agent's last connect failed, readable without hovering (#6160), on
 * the sidebar's one failed-row line ({@link RowReasonLine}). A host without
 * the agent is no failure: its line is neutral (#6692).
 */
export function AgentReasonLine({ agentId, reason, onStep }: AgentReasonLineProps) {
  return (
    <RowReasonLine
      reason={reason}
      onStep={onStep}
      testId={`agent-reason-${agentId}`}
      stepsTestId={`agent-reason-steps-${agentId}`}
      stepTestId={(step) => `agent-reason-step-${step}-${agentId}`}
    />
  );
}

import type { AgentFailureReason, AgentFailureStepId } from "./agentFailureReason";

/** Props for {@link AgentReasonLine}. */
export interface AgentReasonLineProps {
  /** The agent whose last connect failed (its test ids carry it). */
  agentId: string;
  /** What the row says about the failure. */
  reason: AgentFailureReason;
  /** Take one of the reason's next steps. */
  onStep: (step: AgentFailureStepId) => void;
}

/** Why an agent's last connect failed, readable without hovering (#6160). */
export function AgentReasonLine({ agentId, reason, onStep }: AgentReasonLineProps) {
  return (
    <p
      className="agent-node__hint agent-node__reason service-row__reason"
      data-state="error"
      data-testid={`agent-reason-${agentId}`}
    >
      {reason.text}
      {reason.steps.map((step) => (
        <span key={step.id}>
          {" "}
          <button
            type="button"
            className="service-row__next"
            onClick={() => onStep(step.id)}
            data-testid={`agent-reason-step-${step.id}-${agentId}`}
          >
            {step.label}
          </button>
        </span>
      ))}
    </p>
  );
}

import { BreakableToken, TruncatedText } from "@/components/ui";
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

/**
 * The reason's sentence. Its host stays on one line, cut with "…" and whole in
 * a tooltip when it is wider than the row; anything else (a raw error) wraps
 * only at the joints of its paths and hosts (#6392).
 */
function ReasonText({ reason }: { reason: AgentFailureReason }) {
  const at = reason.host ? reason.text.indexOf(reason.host) : -1;
  if (!reason.host || at < 0) return <BreakableToken text={reason.text} />;
  return (
    <>
      {reason.text.slice(0, at)}
      <TruncatedText className="ui-token-host">{reason.host}</TruncatedText>
      {reason.text.slice(at + reason.host.length)}
    </>
  );
}

/**
 * Why an agent's last connect failed, readable without hovering (#6160). A
 * host without the agent is no failure: its line is neutral (#6692). Its
 * next steps sit on their own line under the sentence, as padded buttons
 * apart from each other with a "·", so two of them never read as one link
 * (#6526).
 */
export function AgentReasonLine({ agentId, reason, onStep }: AgentReasonLineProps) {
  return (
    <p
      className="agent-node__hint agent-node__reason service-row__reason"
      data-state={reason.tone}
      data-testid={`agent-reason-${agentId}`}
    >
      <ReasonText reason={reason} />
      {reason.steps.length > 0 && (
        <span className="agent-node__steps" data-testid={`agent-reason-steps-${agentId}`}>
          {reason.steps.map((step, index) => (
            <span key={step.id} className="service-row__step">
              {index > 0 && (
                <span className="agent-node__step-sep" aria-hidden="true">
                  {" · "}
                </span>
              )}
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
        </span>
      )}
    </p>
  );
}

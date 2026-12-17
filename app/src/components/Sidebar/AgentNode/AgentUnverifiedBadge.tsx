import { ShieldAlert } from "lucide-react";
import "./AgentUnverifiedBadge.css";

/** What the badge says, on hover and to screen readers. */
export const UNVERIFIED_AGENT_DESCRIPTION =
  "Unverified agent: installed from a binary no termiHub key verified. A verified update replaces it.";

/** Props for {@link AgentUnverifiedBadge}. */
export interface AgentUnverifiedBadgeProps {
  "data-testid"?: string;
}

/**
 * The agent row's "unverified agent" marker (#7776): the installed agent came
 * from a binary no termiHub key verified, such as a local file without a
 * valid signature. The backend sets and clears it.
 */
export function AgentUnverifiedBadge({ "data-testid": testId }: AgentUnverifiedBadgeProps) {
  return (
    <span
      className="agent-unverified-badge"
      role="img"
      aria-label={UNVERIFIED_AGENT_DESCRIPTION}
      title={UNVERIFIED_AGENT_DESCRIPTION}
      data-testid={testId}
    >
      <ShieldAlert className="agent-unverified-badge__icon" aria-hidden="true" />
      <span className="agent-unverified-badge__label">Unverified</span>
    </span>
  );
}

import { ShieldAlert } from "lucide-react";
import { AgentUpdateMarker, useAgentUpdateMarker } from "@/components/AgentUpdateBanner";
import { AgentUnverifiedBadge, UNVERIFIED_AGENT_DESCRIPTION } from "./AgentUnverifiedBadge";
import "./AgentStatusMarkers.css";

/** Props of {@link AgentStatusMarkers}. */
export interface AgentStatusMarkersProps {
  agentId: string;
  /** The agent was installed from a binary no termiHub key verified (#7776). */
  unverified: boolean;
  /** Flag a staged or waiting update: only a connected agent has one (#5821). */
  showUpdate: boolean;
}

/**
 * The agent row's status markers after its name: the unverified badge
 * (#7776) and the update marker (#5821). With both on the row, a narrow row
 * shows them as one marker whose tooltip lists both (#8042), so the agent's
 * name keeps its room; `ConnectionList.css` switches between the two looks.
 */
export function AgentStatusMarkers({ agentId, unverified, showUpdate }: AgentStatusMarkersProps) {
  const update = useAgentUpdateMarker(agentId);
  const merged = unverified && showUpdate && update !== null;
  const mergedLabel = merged ? `${UNVERIFIED_AGENT_DESCRIPTION}\n${update.label}` : "";
  return (
    <>
      {unverified && <AgentUnverifiedBadge data-testid={`agent-unverified-badge-${agentId}`} />}
      {showUpdate && <AgentUpdateMarker agentId={agentId} />}
      {merged && (
        <span
          className={`agent-status-marker${update.waiting ? " agent-status-marker--waiting" : ""}`}
          role="img"
          aria-label={mergedLabel}
          title={mergedLabel}
          data-testid={`agent-status-marker-${agentId}`}
        >
          <ShieldAlert className="agent-status-marker__icon" aria-hidden="true" />
        </span>
      )}
    </>
  );
}

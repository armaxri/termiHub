import { FieldLink } from "@/components/ui/FieldLink";
import { useAppStore } from "@/store/appStore";
import { AGENT_FEATURE_OFF_REASON, EDIT_AGENT_LABEL } from "@/utils/agentFeatures";

/** Props for {@link AgentDockerOffNote}. */
export interface AgentDockerOffNoteProps {
  /** The agent whose Docker sessions switch is off. */
  agentId: string;
}

/**
 * The Type field's line on an agent's new connection while the agent's own
 * Docker sessions switch is off (#9472): Docker is missing from the list, and
 * this says why, with **Edit agent** to turn it back on.
 */
export function AgentDockerOffNote({ agentId }: AgentDockerOffNoteProps) {
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  return (
    <span data-testid="connection-editor-agent-docker-off">
      Docker: {AGENT_FEATURE_OFF_REASON}{" "}
      <FieldLink
        onGoToField={() => openConnectionEditorTab(agentId)}
        testId="connection-editor-agent-docker-off-edit"
      >
        {EDIT_AGENT_LABEL}
      </FieldLink>
    </span>
  );
}

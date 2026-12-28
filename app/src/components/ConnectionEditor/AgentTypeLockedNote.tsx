import { FieldLink } from "@/components/ui/FieldLink";
import { useAppStore } from "@/store/appStore";

/** Why the Type of a saved agent connection is locked (#9892). */
export const AGENT_TYPE_LOCKED_REASON = "A saved connection keeps its type.";

/** Props for {@link AgentTypeLockedNote}. */
export interface AgentTypeLockedNoteProps {
  /** The agent the connection is saved on. */
  agentId: string;
  /** The agent's name, for the link's words. */
  agentName: string;
  /** The saved connection's folder on the agent; the new one starts there too. */
  folderId: string | null;
}

/**
 * The Type field's line in Edit agent connection (#9892): the type is locked
 * for good, this says so in place, and **New connection on <agent>** opens a
 * new connection editor on the same agent for another type.
 */
export function AgentTypeLockedNote({ agentId, agentName, folderId }: AgentTypeLockedNoteProps) {
  const openAgentDefinitionEditorTab = useAppStore((s) => s.openAgentDefinitionEditorTab);
  return (
    <span data-testid="connection-editor-agent-type-locked">
      {AGENT_TYPE_LOCKED_REASON}{" "}
      <FieldLink
        onGoToField={() => openAgentDefinitionEditorTab(agentId, "new", folderId)}
        testId="connection-editor-agent-type-locked-new"
      >
        New connection on {agentName}
      </FieldLink>
    </span>
  );
}

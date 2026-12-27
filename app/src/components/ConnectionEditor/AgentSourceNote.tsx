import type { ConnectionEditorPrefillSource } from "@/types/terminal";
import { agentRouteWarning } from "@/utils/remoteAgentFromSsh";

/** Props of {@link AgentSourceNote}. */
export interface AgentSourceNoteProps {
  source: ConnectionEditorPrefillSource;
}

/**
 * The New remote agent editor's line naming where its settings were copied
 * from (#9470), e.g. `From SSH connection “Build Box”`, and a warning when
 * the source goes through a jump host or proxy the agent does not have.
 */
export function AgentSourceNote({ source }: AgentSourceNoteProps) {
  const warning = agentRouteWarning(source);
  return (
    <>
      <p className="settings-form__hint" data-testid="connection-editor-agent-source">
        {source.label}. A copy: change it here without changing the original.
      </p>
      {warning && (
        <p
          className="settings-form__hint settings-form__hint--warning"
          role="note"
          data-testid="connection-editor-agent-source-route"
        >
          {warning}
        </p>
      )}
    </>
  );
}

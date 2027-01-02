import { Field } from "@/components/ui";
import { RunLocationSelect } from "@/components/RunLocationSelect";
import type { RemoteAgentDefinition } from "@/types/connection";

/** The row's label: the Services editors' "Run on" words (#10234). */
export const RUN_ON_LABEL = "Run on";

/** The row's line while the agent is offline (#10234). */
export function agentOfflineNote(agentName: string): string {
  return `${agentName} is offline.`;
}

/** Props for {@link AgentRunOnField}. */
export interface AgentRunOnFieldProps {
  /** The agent the connection is (or will be) saved on. */
  agent: RemoteAgentDefinition;
  /** Every remote agent, for the shared control's options. */
  agents: RemoteAgentDefinition[];
}

/** No-op: the agent of an agent connection is fixed. */
const keepAgent = () => {};

/**
 * The **Run on** row of an agent connection editor (#10234): names the agent
 * the connection is on, with the same control the tunnel and file-server
 * editors use for their run location, read-only because the agent is fixed.
 * An offline agent says so on the row.
 */
export function AgentRunOnField({ agent, agents }: AgentRunOnFieldProps) {
  return (
    <Field
      variant="settings"
      label={RUN_ON_LABEL}
      hint={agent.connectionState === "disconnected" ? agentOfflineNote(agent.name) : undefined}
      data-testid="connection-editor-run-on-field"
    >
      <RunLocationSelect
        value={{ kind: "agent", agentId: agent.id }}
        agents={agents}
        onChange={keepAgent}
        disabled
        aria-label={RUN_ON_LABEL}
        data-testid="connection-editor-run-on"
      />
    </Field>
  );
}

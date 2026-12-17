import { useMemo } from "react";

import { useJustSavedRowOf } from "@/hooks/useJustSavedRow";
import { agentDefinitionRowKey } from "@/store/savedRows";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useProjectedConnections } from "@/store/useProjectedConnections";

/**
 * The row keys the Connections tree marks as just saved (#8029): the connection
 * and the agent connection the editor saved last, each once its row is in the
 * tree. Provide them through `JustSavedRowsContext`; a row reads its own with
 * `useIsJustSavedRow` (a connection by its id, an agent's connection by
 * `agentDefinitionRowKey`).
 */
export function useJustSavedTreeRows(): readonly string[] {
  const { connections } = useProjectedConnections();
  const { agentDefinitions } = useProjectedAgents();
  const connection = useJustSavedRowOf("connections", (id) => connections.some((c) => c.id === id));
  const agentConnection = useJustSavedRowOf("agentConnections", (key) =>
    Object.entries(agentDefinitions).some(([agentId, defs]) =>
      defs.some((d) => agentDefinitionRowKey(agentId, d.id) === key)
    )
  );
  const connectionId = connection?.id;
  const agentConnectionKey = agentConnection?.id;
  return useMemo(
    () => [connectionId, agentConnectionKey].filter((key): key is string => key !== undefined),
    [connectionId, agentConnectionKey]
  );
}

import { createContext, useContext } from "react";

import { MenuLabel, MenuSeparator } from "@/components/ui";
import { agentChangesUnavailableReason } from "@/utils/agentReconnectingGate";

/**
 * Whether the surface's change actions are unavailable because its agent is
 * reconnecting (#7346). Provided by the file browser of an agent-hosted
 * session, so its row menus need no extra prop through every memoized row.
 */
export const AgentChangesBlockedContext = createContext(false);

/** Whether the nearest surface's agent is reconnecting. */
export function useAgentChangesBlocked(): boolean {
  return useContext(AgentChangesBlockedContext);
}

/**
 * The first line of a menu whose change actions are disabled because the
 * agent is reconnecting (#7346): it says why, once, for all of them. Renders
 * nothing while the agent is connected.
 */
export function AgentReconnectingMenuNote({ blocked }: { blocked: boolean }) {
  if (!blocked) return null;
  return (
    <>
      <MenuLabel className="ui-menu__label--note" data-testid="agent-reconnecting-menu-note">
        {agentChangesUnavailableReason()}
      </MenuLabel>
      <MenuSeparator />
    </>
  );
}

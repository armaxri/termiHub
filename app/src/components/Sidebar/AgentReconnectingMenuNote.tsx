import { createContext, useContext } from "react";

import { MenuLabel, MenuSeparator } from "@/components/ui";
import { agentChangesUnavailableReason } from "@/utils/agentReconnectingGate";

/**
 * Whether the surface's change actions are unavailable because its agent is
 * reconnecting (#7346). Provided by the file browser of an agent-hosted
 * session, so its row menus need no extra prop through every memoized row.
 */
export const AgentChangesBlockedContext = createContext(false);

/**
 * Why the surface's change actions are unavailable, when the cause is not the
 * agent reconnecting: the file browser's dropped session (#8930). `null`
 * keeps the agent's sentence.
 */
export const ChangesUnavailableReasonContext = createContext<string | null>(null);

/** Whether the nearest surface's agent is reconnecting. */
export function useAgentChangesBlocked(): boolean {
  return useContext(AgentChangesBlockedContext);
}

/**
 * Why the nearest surface's change actions are off, or `null` while they are
 * on: the reason its menu rows give as "off with a reason" (#9023), the same
 * sentence as {@link AgentReconnectingMenuNote}.
 */
export function useChangesUnavailableReason(): string | null {
  const blocked = useContext(AgentChangesBlockedContext);
  const reason = useContext(ChangesUnavailableReasonContext);
  return blocked ? (reason ?? agentChangesUnavailableReason()) : null;
}

/**
 * The first line of a menu whose change actions are disabled because the
 * agent is reconnecting (#7346): it says why, once, for all of them. Renders
 * nothing while the agent is connected.
 */
export function AgentReconnectingMenuNote({ blocked }: { blocked: boolean }) {
  const reason = useContext(ChangesUnavailableReasonContext);
  if (!blocked) return null;
  return (
    <>
      <MenuLabel className="ui-menu__label--note" data-testid="agent-reconnecting-menu-note">
        {reason ?? agentChangesUnavailableReason()}
      </MenuLabel>
      <MenuSeparator />
    </>
  );
}

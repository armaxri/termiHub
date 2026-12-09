import { useCallback, useSyncExternalStore } from "react";
import { currentAgentsView, onAgentsView } from "@/store/agentsBridge";
import { isAgentDefinitionFavorite } from "@/utils/connectionFavorites";

/** Subscribe to the projected agents view (the row's parent keeps it live). */
function subscribe(onChange: () => void): () => void {
  const unsubscribe = onAgentsView(onChange);
  return () => {
    unsubscribe();
  };
}

/**
 * Whether the agent's connection definition is starred (#7230). A boolean, so
 * a memoised row re-renders only when its own star flips.
 */
export function useAgentDefinitionStarred(agentId: string, definitionId: string): boolean {
  const read = useCallback(
    () =>
      isAgentDefinitionFavorite(
        currentAgentsView().remoteAgents.find((a) => a.id === agentId),
        definitionId
      ),
    [agentId, definitionId]
  );
  return useSyncExternalStore(subscribe, read, read);
}

import { useCallback, useState, type ReactElement } from "react";
import { t } from "@/i18n/catalog";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { currentAgentsView } from "@/store/agentsBridge";
import { useAppStore } from "@/store/appStore";
import { hiddenRemoteAgents } from "@/store/hiddenWhileDeleting";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { DeleteFocus } from "@/utils/deleteFocus";
import { readAgentShutdownImpact } from "../agentShutdown";
import {
  agentDeleteLeavesRunning,
  remoteAgentDeleteDetails,
  type AgentDeleteImpact,
} from "../agentDeleteMessages";
import { ConfirmAgentDeleteDialog } from "../ConfirmAgentDeleteDialog";

/** How one agent delete goes. */
interface AgentDeleteTarget {
  /** The agent's own confirm already asked (it runs something on its host). */
  confirmed?: boolean;
  /** Stop and delete stopped what it ran first, which Undo cannot bring back. */
  stopped?: boolean;
}

/** What the confirm counts: only a connected agent can be asked. */
interface AgentDeleteFacts {
  impact: AgentDeleteImpact | null;
  savedConnections: number | null;
}

function deleteFacts(agent: Pick<RemoteAgentDefinition, "id" | "connectionState">) {
  if (agent.connectionState !== "connected") return { impact: null, savedConnections: null };
  return {
    impact: readAgentShutdownImpact(agent.id),
    savedConnections: currentAgentsView().agentDefinitions[agent.id]?.length ?? 0,
  } satisfies AgentDeleteFacts;
}

/** What {@link useAgentDelete} returns. */
export interface AgentDelete {
  /**
   * Delete the agent: asks first, then offers Undo. `focus` (from
   * `captureDeleteFocus`, #9723) moves focus on once the row is gone and back
   * after Undo.
   */
  request: (focus?: DeleteFocus) => void;
  /** The confirms. Render them once. */
  dialog: ReactElement;
}

/**
 * Delete a saved remote agent through the one delete flow (#7909, #10132):
 * confirm, then Undo. The agent hides at once and is removed (disconnected,
 * its bookmarks pruned, its credential removed) only once the Undo window
 * ended, so Undo brings its entry back exactly as it was, with its saved
 * connections and folders.
 *
 * It confirms as the other deletes do: a connected agent always asks, as its
 * delete disconnects it; a disconnected one asks with "Don't ask again". An
 * agent that runs something on its host asks through its own confirm, which
 * offers Stop and delete (#7124); the delete then goes on without asking
 * again.
 */
export function useAgentDelete(agent: RemoteAgentDefinition): AgentDelete {
  const [stopFirst, setStopFirst] = useState<
    (AgentDeleteFacts & { impact: AgentDeleteImpact; focus?: DeleteFocus }) | null
  >(null);

  const deletion = useUndoableDelete<AgentDeleteTarget>({
    entity: "agent",
    describe: ({ stopped }) => {
      const { impact, savedConnections } = deleteFacts(agent);
      return {
        name: agent.name,
        details: remoteAgentDeleteDetails(agent, impact, savedConnections),
        alwaysAsk: agent.connectionState !== "disconnected",
        toastDescription: stopped ? t("agent.delete.stopped") : undefined,
      };
    },
    confirm: ({ confirmed }) => !confirmed,
    removal: {
      hidden: hiddenRemoteAgents,
      id: () => agent.id,
      // The store disconnects it, prunes what belongs to it, and reports a
      // failure itself.
      commit: async () => {
        useAppStore.getState().deleteRemoteAgent(agent.id);
      },
      toastTestId: "agent-delete-undo-toast",
    },
  });

  const requestDelete = deletion.request;
  const request = useCallback(
    (focus?: DeleteFocus) => {
      // Counted once, when the delete is asked for.
      const { impact, savedConnections } = deleteFacts(agent);
      if (impact !== null && agentDeleteLeavesRunning(impact)) {
        setStopFirst({ impact, savedConnections, focus });
        return;
      }
      requestDelete({}, focus);
    },
    [agent, requestDelete]
  );

  const dialog = (
    <>
      {deletion.dialog}
      {stopFirst && (
        <ConfirmAgentDeleteDialog
          agent={agent}
          impact={stopFirst.impact}
          savedConnections={stopFirst.savedConnections}
          onDelete={(stopped) => {
            setStopFirst(null);
            requestDelete({ confirmed: true, stopped }, stopFirst.focus);
          }}
          onCancel={() => setStopFirst(null)}
        />
      )}
    </>
  );

  return { request, dialog };
}

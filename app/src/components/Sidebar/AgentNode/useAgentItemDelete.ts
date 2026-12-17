import { useRef } from "react";
import { useUndoableDelete, type UndoableDelete } from "@/hooks/useUndoableDelete";
import { currentAgentsView } from "@/store/agentsBridge";
import { useAppStore } from "@/store/appStore";
import { hiddenAgentConnections, hiddenAgentFolders } from "@/store/hiddenWhileDeleting";
import { rescueFocusAfterRemoval, type FocusTarget } from "@/utils/treeRowKeys";
import { agentFolderDeleteDetails } from "../agentDeleteMessages";

/** An agent connection or folder to delete, and where focus goes after. */
export interface AgentItemDeleteTarget {
  id: string;
  name: string;
  /** For a folder: how many connections move to the top level. */
  connectionCount?: number;
}

/** The delete flow plus the focus target a keyboard-started delete captured. */
export interface AgentItemDelete extends UndoableDelete<AgentItemDeleteTarget> {
  /** Set before `request` from a key press: where focus goes once the row is gone. */
  focusAfter: { current: FocusTarget | null };
}

/**
 * Delete a connection or folder saved on a remote agent through the one
 * delete flow (#7909): confirm, then Undo. The row hides at once and the
 * agent deletes it only once the Undo window ended.
 */
export function useAgentItemDelete(
  agentId: string,
  kind: "connection" | "folder"
): AgentItemDelete {
  const deleteAgentDef = useAppStore((s) => s.deleteAgentDef);
  const deleteAgentFolder = useAppStore((s) => s.deleteAgentFolder);
  const focusAfter = useRef<FocusTarget | null>(null);
  const hidden = kind === "connection" ? hiddenAgentConnections : hiddenAgentFolders;

  const deletion = useUndoableDelete<AgentItemDeleteTarget>({
    entity: kind,
    describe: ({ name, connectionCount }) => ({
      name,
      details: [kind === "folder" ? agentFolderDeleteDetails(connectionCount ?? 0) : null],
    }),
    removal: {
      hidden,
      id: ({ id }) => id,
      commit: async ({ id }) => {
        if (kind === "connection") await deleteAgentDef(agentId, id);
        else await deleteAgentFolder(agentId, id);
        // The store reports a failed delete itself; the row then comes back.
        const view = currentAgentsView();
        const still =
          kind === "connection"
            ? view.agentDefinitions[agentId]?.some((d) => d.id === id)
            : view.agentFolders[agentId]?.some((f) => f.id === id);
        if (still) hidden.getState().show(id);
      },
      toastTestId: `agent-${kind}-delete-undo-toast`,
    },
    onDeleted: () => {
      if (focusAfter.current) rescueFocusAfterRemoval(focusAfter.current);
      focusAfter.current = null;
    },
    onCancelled: () => {
      focusAfter.current = null;
    },
  });

  return { ...deletion, focusAfter };
}

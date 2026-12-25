import { type ReactNode } from "react";
import { useDroppable } from "@dnd-kit/core";
import { DROP_LIST_OVER_CLASS } from "@/hooks/useListReorder";
import { useTreeDragSource } from "../treeDragSource";
import { AGENT_FOLDER_DRAG_TYPE, AGENT_ROOT_DROP_TYPE } from "./agentTreeModel";

export interface AgentRootDropZoneProps {
  agentId: string;
  children: ReactNode;
  onAreaClick?: (event: React.MouseEvent) => void;
  /** Accessible label of the agent's group of rows (its name). */
  ariaLabel: string;
  /** Roving-nav keyboard handler is per-row; the group catches what bubbles. */
  onKeyDown?: (event: React.KeyboardEvent) => void;
}

export function AgentRootDropZone({
  agentId,
  children,
  onAreaClick,
  ariaLabel,
  onKeyDown,
}: AgentRootDropZoneProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: `agent-root:${agentId}`,
    data: { type: AGENT_ROOT_DROP_TYPE, agentId },
  });
  // Plain drag values, not dnd-kit's per-pointer-move context (#6585).
  const drag = useTreeDragSource();
  // A saved connection or a folder of this agent goes to its top level (#7986).
  const isAgentConnectionOver =
    isOver &&
    (drag.type === "agent-connection" || drag.type === AGENT_FOLDER_DRAG_TYPE) &&
    drag.agentId === agentId;

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the agent row's group in the Remote agents roving tree (#8593): focus lives on its rows (WAI-ARIA APG), and this catches their keys; a click on empty space clears the selection, as Escape on a row does
    <div
      ref={setNodeRef}
      className={`connection-list__tree connection-list__tree--agent${isAgentConnectionOver ? ` ${DROP_LIST_OVER_CLASS}` : ""}`}
      onClick={onAreaClick}
      onKeyDown={onKeyDown}
      // The agent header's group in the Remote agents tree (#8593).
      role="group"
      aria-label={ariaLabel}
      data-agent-tree={agentId}
    >
      {children}
    </div>
  );
}

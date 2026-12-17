import { type ReactNode } from "react";
import { useDroppable } from "@dnd-kit/core";
import { DROP_LIST_OVER_CLASS } from "@/hooks/useListReorder";
import { useTreeDragSource } from "../treeDragSource";

export interface AgentRootDropZoneProps {
  agentId: string;
  children: ReactNode;
  onAreaClick?: (event: React.MouseEvent) => void;
  /** Accessible label for the tree (the agent name). */
  ariaLabel: string;
  /** Roving-nav keyboard handler is per-row, but the tree owns the ARIA role. */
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
    data: { type: "agent-root", agentId },
  });
  // Plain drag values, not dnd-kit's per-pointer-move context (#6585).
  const drag = useTreeDragSource();
  const isAgentConnectionOver =
    isOver && drag.type === "agent-connection" && drag.agentId === agentId;

  return (
    // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG), and this catches their keys; a click on empty space clears the selection, as Escape on a row does
    <div
      ref={setNodeRef}
      className={`connection-list__tree connection-list__tree--agent${isAgentConnectionOver ? ` ${DROP_LIST_OVER_CLASS}` : ""}`}
      onClick={onAreaClick}
      onKeyDown={onKeyDown}
      role="tree"
      aria-label={ariaLabel}
      data-agent-tree={agentId}
    >
      {children}
    </div>
  );
}

import { useCallback } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { pointerDragAttributes } from "@/components/ui/dragAttributes";

/** The drag id of a folder row whose drop id is `dndId`. */
export function folderDragId(dndId: string): string {
  return `folder-drag:${dndId}`;
}

/** Options of {@link useFolderRowDnd}. */
export interface FolderRowDndOptions {
  /** The folder's id: the drop target's id (unless `dndId` is given). */
  folderId: string;
  /**
   * The id the row has in the drag context, where it must be unique; the
   * folder's id by default. A list whose folder ids may repeat in one context
   * (an agent's, next to the connections and other agents) scopes it.
   */
  dndId?: string;
  /** The drop target's `data.type`, which the list's drag-end reads. */
  dropType: string;
  /** The dragged folder's `data.type`. */
  dragType: string;
  /** More drag data (the folder, the subtree it cannot go into). */
  dragData?: Record<string, unknown>;
  /** More drop data (an agent folder's agent and folder id). */
  dropData?: Record<string, unknown>;
  /** The roving-nav ref of the row. */
  rowRef: (el: HTMLButtonElement | null) => void;
}

/**
 * The drag wiring of a folder row, one for every foldered list (#6839,
 * #7907): the row is a drop target (items and folders go into it) and a drag
 * handle (dropped on a folder it nests there, on the list's empty space it
 * goes to the top level). One ref makes the button both, and a roving row.
 */
export function useFolderRowDnd({
  folderId,
  dndId = folderId,
  dropType,
  dragType,
  dragData,
  dropData,
  rowRef,
}: FolderRowDndOptions) {
  const { setNodeRef, isOver, active } = useDroppable({
    id: dndId,
    data: { type: dropType, ...dropData },
  });
  const {
    attributes: dragAttributes,
    listeners: dragListeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({ id: folderDragId(dndId), data: { type: dragType, ...dragData } });
  const setRowNode = useCallback(
    (el: HTMLButtonElement | null) => {
      setNodeRef(el);
      setDragRef(el);
      rowRef(el);
    },
    [setNodeRef, setDragRef, rowRef]
  );
  /** The drag over the row, for its highlight: what it is decides whether it may drop. */
  const activeData = isOver
    ? (active?.data.current as Record<string, unknown> | undefined)
    : undefined;
  return {
    setRowNode,
    isOver,
    activeData,
    isDragging,
    dragAttributes: pointerDragAttributes(dragAttributes),
    dragListeners,
  };
}

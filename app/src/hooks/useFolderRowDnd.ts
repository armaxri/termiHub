import { useCallback } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";

/** Options of {@link useFolderRowDnd}. */
export interface FolderRowDndOptions {
  /** The folder's id: the drop target's id. */
  folderId: string;
  /** The drop target's `data.type`, which the list's drag-end reads. */
  dropType: string;
  /** The dragged folder's `data.type`. */
  dragType: string;
  /** More drag data (the folder, the subtree it cannot go into). */
  dragData?: Record<string, unknown>;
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
  dropType,
  dragType,
  dragData,
  rowRef,
}: FolderRowDndOptions) {
  const { setNodeRef, isOver, active } = useDroppable({ id: folderId, data: { type: dropType } });
  const {
    attributes: dragAttributes,
    listeners: dragListeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({ id: `folder-drag:${folderId}`, data: { type: dragType, ...dragData } });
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
  return { setRowNode, isOver, activeData, isDragging, dragAttributes, dragListeners };
}

import { useCallback } from "react";
import {
  pointerWithin,
  useDndContext,
  useDraggable,
  useDroppable,
  type CollisionDetection,
} from "@dnd-kit/core";
import type { PaneSide } from "@/services/paneTransfer";
import type { FileEntry } from "@/types/connection";

/** What a dragged pane row carries (dnd-kit `data`). */
export interface PaneDragData {
  side: PaneSide;
  entries: FileEntry[];
}

/**
 * What a pane drop target carries (dnd-kit `data`): the pane itself (its
 * current folder), or a folder row in it (`destDir`, #6643).
 */
export interface PaneDropData {
  side: PaneSide;
  destDir?: string;
}

/** Narrow an unknown dnd-kit `data.current` to a {@link PaneDropData}. */
function asPaneDrop(data: unknown): PaneDropData | null {
  const d = data as Partial<PaneDropData> | null | undefined;
  return d && (d.side === "local" || d.side === "remote") ? (d as PaneDropData) : null;
}

/**
 * Pointer-within collision detection that prefers a folder row over the pane
 * around it (#6643): both contain the pointer, and the drop must land in the
 * folder the pointer is on, not in the pane's current folder.
 */
export const paneCollisionDetection: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  const isFolderRow = (id: string | number) =>
    !!asPaneDrop(args.droppableContainers.find((c) => c.id === id)?.data.current)?.destDir;
  const folder = hits.find((h) => isFolderRow(h.id));
  return folder ? [folder, ...hits.filter((h) => h !== folder)] : hits;
};

/**
 * Wire one pane row for drag and drop: every row is a drag source; a folder
 * row is also a drop target for drags from the other pane, and reports
 * `dropTarget` while such a drag hovers it (the sidebar's folder-row
 * highlight, #6643). Drags inside one pane do not move anything.
 */
export function usePaneRowDnd(side: PaneSide, entry: FileEntry, dragEntries: FileEntry[]) {
  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({
    id: `${side}:${entry.path}`,
    data: { side, entries: dragEntries } satisfies PaneDragData,
  });
  const { active } = useDndContext();
  const dragSide = (active?.data.current as PaneDragData | undefined)?.side;
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `transfer-pane-${side}-dir:${entry.path}`,
    data: { side, destDir: entry.path } satisfies PaneDropData,
    disabled: !entry.isDirectory || (dragSide !== undefined && dragSide === side),
  });
  const setNodeRef = useCallback(
    (el: HTMLElement | null) => {
      setDragRef(el);
      setDropRef(el);
    },
    [setDragRef, setDropRef]
  );
  // The listbox owns focus and keyboard handling; the row only takes pointer
  // input, so drop dnd-kit's own focus / role attributes.
  const { role: _role, tabIndex: _tabIndex, ...dragAttributes } = attributes;
  const dropTarget = isOver && dragSide !== undefined && dragSide !== side;
  return { setNodeRef, listeners, dragAttributes, isDragging, dropTarget };
}

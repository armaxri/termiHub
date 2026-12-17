import React, { useCallback } from "react";
import { DndContext, pointerWithin, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { ReleaseScopedPointerSensor } from "@/utils/releaseScopedPointerSensor";
import { announceReorder, dropReorderMove, type ReorderMove } from "@/hooks/useListReorder";

/**
 * The pointer distance before a press becomes a drag, the same in every list.
 * One object for every render (#6585): dnd-kit memoises a sensor on its
 * options' identity, and a new sensor would re-render every draggable row.
 */
export const REORDER_POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 8 } };

/** The drag sensors every reorderable list uses. */
export function useReorderSensors() {
  const pointer = useSensor(ReleaseScopedPointerSensor, REORDER_POINTER_SENSOR_OPTIONS);
  return useSensors(pointer);
}

/** Props of {@link ReorderList}. */
export interface ReorderListProps {
  /** The rows' drag type, as given to {@link useReorderRow}. */
  type: string;
  /** The list's full stored order: the moves are indices into it. */
  items: readonly { id: string }[];
  /** Apply and persist a move (the list's `reorder*(oldIndex, newIndex)`). */
  onReorder: (move: ReorderMove) => void;
  /** The item's name, for the screen-reader announcement after a drop. */
  nameOf?: (id: string) => string;
  children: React.ReactNode;
}

/**
 * The drag context of a flat reorderable list: dropping a row on a sibling
 * moves it there, through `onReorder`.
 */
export function ReorderList({ type, items, onReorder, nameOf, children }: ReorderListProps) {
  const sensors = useReorderSensors();
  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over) return;
      if (active.data.current?.type !== type || over.data.current?.type !== type) return;
      const move = dropReorderMove(items, String(active.id), String(over.id));
      if (!move) return;
      onReorder(move);
      if (nameOf) announceReorder(nameOf(String(active.id)), move.newIndex + 1, items.length);
    },
    [type, items, onReorder, nameOf]
  );
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragEnd={handleDragEnd}
      // dnd-kit's drag instructions and live region go to the body: inside the
      // list (a role="tree") they would be children a tree may not have.
      accessibility={{ container: typeof document === "undefined" ? undefined : document.body }}
    >
      {children}
    </DndContext>
  );
}

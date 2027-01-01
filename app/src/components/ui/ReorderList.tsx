import React, { useCallback, useState } from "react";
import {
  DndContext,
  DragOverlay,
  pointerWithin,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import "./row.css";
import { DND_KEYBOARD_ROUTE, useDndSetup, type DndItem, type DndSetup } from "./dndSetup";
import { DRAG_OVERLAY_CLASS } from "./dragOverlay";
import { announceReorder, dropReorderMove, type ReorderMove } from "@/hooks/useListReorder";
import { DropFocusBridge, useDropFocus } from "@/hooks/useDropFocus";

/**
 * The pointer distance before a press becomes a drag, the same in every list.
 * One object for every render (#6585): dnd-kit memoises a sensor on its
 * options' identity, and a new sensor would re-render every draggable row.
 */
const REORDER_POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 8 } };

/**
 * The drag setup every reorderable list uses (#8589): pointer drags, and a
 * description that names the row menu (Shift+F10) as the keyboard route.
 * Spread it onto the list's `DndContext`.
 */
export function useReorderDnd(nameOf?: (item: DndItem) => string | undefined): DndSetup {
  return useDndSetup({
    pointer: REORDER_POINTER_SENSOR_OPTIONS,
    keyboardRoute: DND_KEYBOARD_ROUTE.menu,
    nameOf,
  });
}

/** Props of {@link ReorderList}. */
export interface ReorderListProps {
  /** The rows' drag type, as given to {@link useReorderRow}. */
  type: string;
  /** The list's full stored order: the moves are indices into it. */
  items: readonly { id: string }[];
  /** Apply and persist a move (the list's `reorder*(oldIndex, newIndex)`). */
  onReorder: (move: ReorderMove) => void;
  /** The item's name: the drag preview shows it, and a screen reader hears it after a drop. */
  nameOf: (id: string) => string;
  /** The item's icon in the drag preview, as the row shows it. */
  iconOf?: (id: string) => React.ReactNode;
  /**
   * The other drags of a foldered list (#7907): folder rows are dragged too,
   * and a row dropped on a folder goes into it. Called first with every drop;
   * `true` means it was handled and is no reorder.
   */
  onDrop?: (event: DragEndEvent) => boolean;
  /** More drag types the preview shows (a folder row's), named by `nameOf` with the drag id. */
  previewTypes?: readonly string[];
  children: React.ReactNode;
}

/**
 * The drag context of a flat reorderable list: dropping a row on a sibling
 * moves it there, through `onReorder`.
 */
export function ReorderList({
  type,
  items,
  onReorder,
  nameOf,
  iconOf,
  onDrop,
  previewTypes,
  children,
}: ReorderListProps) {
  const dnd = useReorderDnd((item) => nameOf(String(item.id)) || undefined);
  // A drop that hides the focused row keeps focus in the list (#7991).
  const dropFocus = useDropFocus();
  // The dragged row, for the preview under the pointer (the one look of
  // `.ui-drag-preview`, as the connection tree shows it).
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      dropFocus.onDragStart(event);
      const dragType = event.active.data.current?.type as string | undefined;
      const shown = dragType === type || (!!dragType && !!previewTypes?.includes(dragType));
      setDraggingId(shown ? String(event.active.id) : null);
    },
    [type, previewTypes, dropFocus]
  );
  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      setDraggingId(null);
      dropFocus.onDragEnd(event);
      const { active, over } = event;
      if (!over) return;
      if (onDrop?.(event)) return;
      if (active.data.current?.type !== type || over.data.current?.type !== type) return;
      const move = dropReorderMove(items, String(active.id), String(over.id));
      if (!move) return;
      onReorder(move);
      announceReorder(nameOf(String(active.id)), move.newIndex + 1, items.length);
    },
    [type, items, onReorder, nameOf, onDrop, dropFocus]
  );
  return (
    <DndContext
      {...dnd}
      collisionDetection={pointerWithin}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => {
        dropFocus.onDragCancel();
        setDraggingId(null);
      }}
    >
      <DropFocusBridge dropFocus={dropFocus}>{children}</DropFocusBridge>
      <DragOverlay className={DRAG_OVERLAY_CLASS}>
        {draggingId !== null ? (
          <div className="ui-drag-preview" data-testid={`${type}-drag-preview`}>
            {iconOf?.(draggingId)}
            <span>{nameOf(draggingId)}</span>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

import React from "react";
import type { DraggableAttributes, DraggableSyntheticListeners } from "@dnd-kit/core";
import { GripVertical } from "lucide-react";
import { reorderKeyShortcuts, reorderShortcutDelta } from "@/hooks/useListReorder";
import { ICON_SIZE } from "./iconSize";
import "./DragHandle.css";

/** Props of {@link DragHandle}. */
export interface DragHandleProps {
  /** What the handle moves, for a screen reader ("Move api"). */
  label: string;
  /**
   * The row's drag props: `useReorderRow`'s or `useSortable`'s attributes and
   * listeners. They carry dnd-kit's drag hint (`aria-describedby`).
   */
  drag: { attributes: DraggableAttributes; listeners: DraggableSyntheticListeners };
  /** Move the row by one with the shared reorder chord (Ctrl/Cmd+Shift+Up/Down). */
  onMove: (delta: -1 | 1) => void;
  /** More keys of the handle (e.g. an automation step's Left / Right and Delete). */
  onKeyDown?: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
  /** The handle's `aria-keyshortcuts`; the shared move keys by default. */
  ariaKeyShortcuts?: string;
  testId?: string;
}

/**
 * The grip a reorderable row is dragged by and takes the move keys on (#9961):
 * automation steps, layout designer tabs and shell integration entries. One
 * look (the grip glyph, the grab cursor, the focus ring) and one key route.
 * The shared chord moves the row; any other key goes to `onKeyDown`, then, if
 * that did not take it, to the drag listeners (a keyboard sensor's Space).
 */
export function DragHandle({
  label,
  drag,
  onMove,
  onKeyDown,
  ariaKeyShortcuts,
  testId,
}: DragHandleProps) {
  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const delta = reorderShortcutDelta(event);
    if (delta !== null) {
      event.preventDefault();
      event.stopPropagation();
      onMove(delta);
      return;
    }
    onKeyDown?.(event);
    if (!event.defaultPrevented) drag.listeners?.onKeyDown?.(event);
  };

  return (
    <button
      type="button"
      className="ui-drag-handle"
      data-testid={testId}
      {...drag.attributes}
      {...drag.listeners}
      onKeyDown={handleKeyDown}
      aria-keyshortcuts={ariaKeyShortcuts ?? reorderKeyShortcuts()}
      aria-label={label}
    >
      <GripVertical size={ICON_SIZE.sm} aria-hidden="true" />
    </button>
  );
}

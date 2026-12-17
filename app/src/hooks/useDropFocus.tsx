import { useEffect, useLayoutEffect, useRef } from "react";
import {
  useDndContext,
  type DragEndEvent,
  type DragStartEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { isFocusLost } from "@/utils/focusGuard";
import { clock, type TimerHandle } from "@/utils/clock";

/**
 * Keeps keyboard focus in a list when a drop hides the dragged row (#7991).
 *
 * Pressing a row to drag it focuses it. Dropped into a closed folder, the row
 * unmounts, the browser drops focus on `<body>`, and focus recovery (#6593)
 * then sends it to the activity bar, whose tooltip pops up over the list. The
 * shared roving-focus rule is that focus stays in the list instead:
 *
 * - on the moved row, when it still shows (an open folder, the top level);
 * - else on the row it was dropped on (the closed folder).
 *
 * Every reorderable list's drag context uses it (`ReorderList` for the flat
 * and foldered lists, the connection tree for connections and remote agents),
 * so they all keep focus the same way. Wire it in two places:
 * {@link useDropFocus}'s handlers in the context's `onDragStart` /
 * `onDragEnd` / `onDragCancel`, and a {@link DropFocusBridge} inside the
 * context, which gives the handlers dnd-kit's row nodes.
 *
 * The row unmounts whenever the store update renders, possibly after a
 * backend round trip, so the drop is watched with a `MutationObserver`; its
 * callback runs before focus recovery's (after the next frame), which then
 * finds focus in place and leaves it.
 */

/** How long after a drop a removal of the dragged row still counts as the drop's. */
export const DROP_FOCUS_WINDOW_MS = 5000;

/** dnd-kit's row nodes, by drag / drop id. */
interface DndNodeLookup {
  draggable: (id: UniqueIdentifier) => HTMLElement | null;
  droppable: (id: UniqueIdentifier) => HTMLElement | null;
}

/** What {@link useDropFocus} gives a drag context. */
export interface DropFocus {
  onDragStart: (event: DragStartEvent) => void;
  onDragEnd: (event: DragEndEvent) => void;
  onDragCancel: () => void;
  /** Written by {@link DropFocusBridge}; read by the handlers. */
  readonly lookup: { current: DndNodeLookup | null };
}

/** A drag whose row held focus. */
interface Started {
  activeId: UniqueIdentifier;
  /** The focused element (the row, or a control inside it). */
  focused: HTMLElement;
}

function createDropFocus(): DropFocus & { dispose: () => void } {
  const lookup: { current: DndNodeLookup | null } = { current: null };
  let started: Started | null = null;
  let observer: MutationObserver | null = null;
  let timer: TimerHandle | undefined;

  const stopWatching = () => {
    observer?.disconnect();
    observer = null;
    clock.clearTimeout(timer);
    timer = undefined;
  };

  const watch = (drag: Started, target: HTMLElement | null) => {
    const settle = () => {
      const active = document.activeElement;
      // The user moved focus on, or the row is still there (a reorder in place).
      if (!isFocusLost() && active !== drag.focused) {
        stopWatching();
        return;
      }
      if (drag.focused.isConnected) return;
      stopWatching();
      if (!isFocusLost()) return;
      const moved = lookup.current?.draggable(drag.activeId) ?? null;
      const next = moved && moved.isConnected ? moved : target?.isConnected ? target : null;
      next?.focus();
    };
    observer = new MutationObserver(settle);
    observer.observe(document.body, { childList: true, subtree: true });
    timer = clock.setTimeout(stopWatching, DROP_FOCUS_WINDOW_MS);
  };

  return {
    lookup,
    onDragStart: (event) => {
      stopWatching();
      started = null;
      const row = lookup.current?.draggable(event.active.id) ?? null;
      const focused = document.activeElement;
      if (row && focused instanceof HTMLElement && row.contains(focused)) {
        started = { activeId: event.active.id, focused };
      }
    },
    onDragEnd: (event) => {
      const drag = started;
      started = null;
      if (!drag || !event.over) return;
      watch(drag, lookup.current?.droppable(event.over.id) ?? null);
    },
    onDragCancel: () => {
      started = null;
    },
    dispose: () => {
      started = null;
      stopWatching();
    },
  };
}

/**
 * The drop-focus handlers of one drag context (#7991): call them from its
 * `onDragStart` / `onDragEnd` / `onDragCancel` and render a
 * {@link DropFocusBridge} inside it. Stable for the component's life.
 */
export function useDropFocus(): DropFocus {
  const ref = useRef<ReturnType<typeof createDropFocus> | null>(null);
  if (ref.current === null) ref.current = createDropFocus();
  const dropFocus = ref.current;
  useEffect(() => dropFocus.dispose, [dropFocus]);
  return dropFocus;
}

/**
 * Hands dnd-kit's row nodes to {@link useDropFocus}'s handlers. Render it
 * inside the `DndContext` the handlers are wired to. Renders nothing.
 */
export function DropFocusBridge({ dropFocus }: { dropFocus: DropFocus }) {
  const { draggableNodes, droppableContainers } = useDndContext();
  useLayoutEffect(() => {
    dropFocus.lookup.current = {
      draggable: (id) => draggableNodes.get(id)?.node.current ?? null,
      droppable: (id) => droppableContainers.get(id)?.node.current ?? null,
    };
  });
  useEffect(
    () => () => {
      dropFocus.lookup.current = null;
    },
    [dropFocus]
  );
  return null;
}

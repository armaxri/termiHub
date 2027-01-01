import { createContext, useContext, useEffect, useLayoutEffect, useRef } from "react";
import type React from "react";
import {
  useDndContext,
  type DragEndEvent,
  type DragStartEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { folderDragId } from "./useFolderRowDnd";
import { focusRovingRowIn, rovingRowScopeOf } from "@/services/focusRecovery";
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
 * A Move to folder from the row menu (#10020), the keyboard alternative to
 * the drag, keeps focus by the same rule and the same code
 * ({@link DropFocus.onMenuMove}, called by `MoveToFolderSubmenu`): on the
 * moved row, else on the folder it went into, else on the list's roving row.
 *
 * Every reorderable list's drag context uses it (`ReorderList` for the flat
 * and foldered lists, the connection tree for connections and remote agents),
 * so they all keep focus the same way. Wire it in two places:
 * {@link useDropFocus}'s handlers in the context's `onDragStart` /
 * `onDragEnd` / `onDragCancel`, and a {@link DropFocusBridge} inside the
 * context around its rows, which gives the handlers dnd-kit's row nodes and
 * the rows' menus the handlers ({@link useMoveFocus}).
 *
 * The row unmounts whenever the store update renders, possibly after a
 * backend round trip, so the drop is watched with a `MutationObserver`; its
 * callback runs before focus recovery's (after the next frame), which then
 * finds focus in place and leaves it.
 */

/** How long after a drop a removal of the dragged row still counts as the drop's. */
const DROP_FOCUS_WINDOW_MS = 5000;

/** A row of a roving tree or listbox, whatever its tab stop. */
const ROW_SELECTOR = '[role="treeitem"], [role="option"], [role="row"]';

/** dnd-kit's row nodes, by drag / drop id. */
interface DndNodeLookup {
  draggable: (id: UniqueIdentifier) => HTMLElement | null;
  droppable: (id: UniqueIdentifier) => HTMLElement | null;
  /** The drag id of the row `node`, or `null` when it is no drag source. */
  draggableIdOf: (node: HTMLElement) => UniqueIdentifier | null;
  /**
   * The row of folder `folderId`: the drop target whose id is the folder's,
   * or whose drop data names it (a list that scopes its folders' drop ids).
   */
  folderRow: (folderId: string) => HTMLElement | null;
}

/** What {@link useDropFocus} gives a drag context. */
export interface DropFocus {
  onDragStart: (event: DragStartEvent) => void;
  onDragEnd: (event: DragEndEvent) => void;
  onDragCancel: () => void;
  /**
   * A Move to folder from the row menu (#10020): call it just before the
   * move, with the menu's row (its trigger, {@link useRowMenuOpener}) and the
   * target folder (`null` = the top level). When the move hides the row,
   * focus goes where a drop would put it.
   */
  onMenuMove: (opener: HTMLElement | null, folderId: string | null) => void;
  /** Written by {@link DropFocusBridge}; read by the handlers. */
  readonly lookup: { current: DndNodeLookup | null };
}

/** A drag whose row held focus. */
interface Started {
  activeId: UniqueIdentifier;
  /** The focused element (the row, or a control inside it). */
  focused: HTMLElement;
}

/** A move to watch: its row, and where focus goes when the move hides it. */
interface Move {
  /** The element that held focus (or gets it back from the closing menu). */
  focused: HTMLElement;
  /** The moved row's node now, when it still shows. */
  moved: () => HTMLElement | null;
  /** The row the move went into (the folder). */
  target: () => HTMLElement | null;
  /** The list, for its roving row when neither shows. */
  scope: Element | null;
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

  const watch = (move: Move) => {
    const settle = () => {
      const active = document.activeElement;
      // A menu move: the menu still holds focus until it closes.
      if (active instanceof Element && active.closest('[role="menu"]')) return;
      // The user moved focus on, or the row is still there (a reorder in place).
      if (!isFocusLost() && active !== move.focused) {
        stopWatching();
        return;
      }
      if (move.focused.isConnected) return;
      stopWatching();
      if (!isFocusLost()) return;
      const moved = move.moved();
      const target = move.target();
      if (moved?.isConnected) moved.focus();
      else if (target?.isConnected) target.focus();
      else focusRovingRowIn(move.scope);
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
      const target = lookup.current?.droppable(event.over.id) ?? null;
      watch({
        focused: drag.focused,
        moved: () => lookup.current?.draggable(drag.activeId) ?? null,
        target: () => target,
        scope: null,
      });
    },
    onMenuMove: (opener, folderId) => {
      stopWatching();
      started = null;
      const row = opener?.matches(ROW_SELECTOR)
        ? opener
        : (opener?.querySelector<HTMLElement>(ROW_SELECTOR) ?? null);
      if (!row) return;
      const activeId = lookup.current?.draggableIdOf(row) ?? null;
      watch({
        focused: row,
        moved: () => (activeId === null ? null : (lookup.current?.draggable(activeId) ?? null)),
        target: () => (folderId === null ? null : (lookup.current?.folderRow(folderId) ?? null)),
        scope: rovingRowScopeOf(row),
      });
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

/** The drop-focus handlers of the drag context around a row (#10020). */
const MoveFocusContext = createContext<DropFocus | null>(null);

/**
 * The drop-focus handlers of the list a row menu belongs to, for its Move to
 * folder (#10020), or `null` outside a {@link DropFocusBridge}.
 */
export function useMoveFocus(): DropFocus | null {
  return useContext(MoveFocusContext);
}

/**
 * Hands dnd-kit's row nodes to {@link useDropFocus}'s handlers, and the
 * handlers to the rows' menus ({@link useMoveFocus}). Render it inside the
 * `DndContext` the handlers are wired to, around the list's rows.
 */
export function DropFocusBridge({
  dropFocus,
  children,
}: {
  dropFocus: DropFocus;
  children?: React.ReactNode;
}) {
  const { draggableNodes, droppableContainers } = useDndContext();
  useLayoutEffect(() => {
    dropFocus.lookup.current = {
      draggable: (id) => draggableNodes.get(id)?.node.current ?? null,
      droppable: (id) => droppableContainers.get(id)?.node.current ?? null,
      draggableIdOf: (node) => {
        for (const [id, entry] of draggableNodes) {
          if (entry?.node.current === node) return id;
        }
        return null;
      },
      folderRow: (folderId) => {
        const own = droppableContainers.get(folderId)?.node.current;
        if (own) return own;
        // A scoped folder row: its drop data names the folder, and it is a
        // folder's drag source too (an item row's data names its folder).
        for (const container of droppableContainers.values()) {
          if (
            container.data.current?.folderId === folderId &&
            draggableNodes.has(folderDragId(String(container.id)))
          ) {
            return container.node.current;
          }
        }
        return null;
      },
    };
  });
  useEffect(
    () => () => {
      dropFocus.lookup.current = null;
    },
    [dropFocus]
  );
  return <MoveFocusContext.Provider value={dropFocus}>{children}</MoveFocusContext.Provider>;
}

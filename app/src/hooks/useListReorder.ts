import { useCallback, useMemo } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { announce } from "@/services/announcer";
import { isMac } from "@/utils/platform";
import { pointerDragAttributes } from "@/components/ui/dragAttributes";

/**
 * The one reorder implementation of the sidebar (#7906, design-system Rule 7):
 * every list with a user order (Connections, Remote agents, Automations,
 * Workspaces, Schedules, Network monitors, Favorites) moves a row the same
 * way, with the same look.
 *
 * - **Drag**: a row is both draggable and a drop target ({@link useReorderRow});
 *   dropping it on a sibling puts it in that sibling's place. The row it would
 *   land on shows the accent line `.ui-row--reorder-over` (`ui/row.css`); the
 *   dragged row dims (`.ui-row--dragging`).
 * - **Keys**: Ctrl/Cmd+Shift+ArrowUp/Down moves the focused row one place
 *   ({@link reorderShortcutDelta}); a flat list gets it from
 *   `useFlatRovingNav`'s `onMove`.
 * - **Menu**: "Move up" / "Move down" in the row menu (`MoveMenuItems`), with
 *   the same key hint ({@link reorderShortcutHint}).
 * - **Screen readers** hear where the row went ({@link announceReorder}).
 * - **Persistence** goes through the list's own `reorder*(oldIndex, newIndex)`
 *   store action, which sends the full id order to the backend.
 *
 * Moves are computed as indices into the list's **full** order (what the
 * backend stores), while the row the user swaps with is the neighbour they can
 * see, so a search or a hidden item never makes a move skip or jump.
 *
 * Built so folders (#7907) can plug in: {@link useReorderRow}'s `accepts`
 * decides which drags a row takes (a connection only reorders among its own
 * folder's rows), and the moves work on any sibling subset.
 */

/** A move of one item in a list: what `arrayMove` / the `reorder*` actions take. */
export interface ReorderMove {
  oldIndex: number;
  newIndex: number;
}

/**
 * The move that puts `activeId` in `overId`'s place in `all`, or `null` when
 * either is unknown or they are the same item.
 */
export function dropReorderMove(
  all: readonly { id: string }[],
  activeId: string,
  overId: string
): ReorderMove | null {
  if (activeId === overId) return null;
  const oldIndex = all.findIndex((item) => item.id === activeId);
  const newIndex = all.findIndex((item) => item.id === overId);
  if (oldIndex === -1 || newIndex === -1) return null;
  return { oldIndex, newIndex };
}

/**
 * The move that swaps `id` with its neighbour one place up (`-1`) or down
 * (`1`) among `siblings` (the rows the user sees, in order), as indices into
 * `all` (the full stored order). `null` when it is already first / last there,
 * or unknown.
 */
export function neighbourReorderMove(
  id: string,
  delta: -1 | 1,
  siblings: readonly { id: string }[],
  all: readonly { id: string }[]
): ReorderMove | null {
  const position = siblings.findIndex((item) => item.id === id);
  if (position === -1) return null;
  const neighbour = siblings[position + delta];
  if (!neighbour) return null;
  return dropReorderMove(all, id, neighbour.id);
}

/** `items` with the move applied (a new array; `items` is untouched). */
export function applyReorderMove<T>(items: readonly T[], move: ReorderMove): T[] {
  const { oldIndex, newIndex } = move;
  if (
    oldIndex === newIndex ||
    oldIndex < 0 ||
    newIndex < 0 ||
    oldIndex >= items.length ||
    newIndex >= items.length
  ) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(oldIndex, 1);
  next.splice(newIndex, 0, moved);
  return next;
}

/**
 * Whether a keydown is the "move this row" shortcut: Ctrl/Cmd+Shift+ArrowUp or
 * ArrowDown (no Alt). Returns the direction, or `null` for any other key.
 */
export function reorderShortcutDelta(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): -1 | 1 | null {
  if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) return null;
  if (event.key === "ArrowUp") return -1;
  if (event.key === "ArrowDown") return 1;
  return null;
}

/** Shortcut hint shown next to Move up / Move down (Cmd on macOS, Ctrl elsewhere). */
export function reorderShortcutHint(direction: "Up" | "Down", mac: boolean = isMac()): string {
  const arrow = direction === "Up" ? "↑" : "↓";
  return mac ? `⌘⇧${arrow}` : `Ctrl+Shift+${arrow}`;
}

/** The `aria-keyshortcuts` value of the move keys (Meta on macOS, Control elsewhere). */
export function reorderKeyShortcuts(mac: boolean = isMac()): string {
  const mod = mac ? "Meta" : "Control";
  return `${mod}+Shift+ArrowUp ${mod}+Shift+ArrowDown`;
}

/** What a screen reader hears after a move: the name and its new place. */
export function reorderAnnouncement(name: string, position: number, count: number): string {
  return `Moved ${name} to position ${position} of ${count}`;
}

/** Tell screen-reader users where a moved row went (polite). */
export function announceReorder(name: string, position: number, count: number): void {
  announce(reorderAnnouncement(name, position, count));
}

/**
 * What a screen reader hears when a move is refused because the row is
 * already at that end (#10274): the key did nothing visible, so say why.
 */
export function reorderEndAnnouncement(name: string, end: "first" | "last"): string {
  return `${name} is already ${end}`;
}

/** Tell screen-reader users a move did nothing: the row is already first / last (polite). */
export function announceReorderEnd(name: string, end: "first" | "last"): void {
  announce(reorderEndAnnouncement(name, end));
}

/** The shared reorder modifiers of a row, from `ui/row.css`. */
export function reorderRowClassName(state: { dragging?: boolean; reorderOver?: boolean }): string {
  const classes: string[] = [];
  if (state.dragging) classes.push("ui-row--dragging");
  if (state.reorderOver) classes.push("ui-row--reorder-over");
  return classes.join(" ");
}

/**
 * The shared move-into modifiers of a drop target (#7993), from `ui/row.css`:
 * a folder row or breadcrumb a drag would land in (`over`) or refuses
 * (`refused`). Connection, folder and file drags all draw it.
 */
export function dropTargetClassName(state: { over?: boolean; refused?: boolean }): string {
  if (state.refused) return "ui-row--drop-refused";
  if (state.over) return "ui-row--drop-over";
  return "";
}

/** The shared look of a whole list or pane a drag would land in (#7993). */
export const DROP_LIST_OVER_CLASS = "ui-row-list--drop-over";

/** Options of {@link useReorderRow}. */
export interface ReorderRowOptions {
  /** The item's id: the drag and drop id. */
  id: string;
  /** The list's drag type (`data.type`): a row only takes drags of its own type. */
  type: string;
  /** More drag data (e.g. the connection itself, for the connection tree). */
  data?: Record<string, unknown>;
  /**
   * Whether this row takes a drag of its type, from the dragged row's data.
   * Defaults to every drag of its type; the connection tree takes only rows
   * of the same folder (#2594), and so will folders elsewhere (#7907).
   */
  accepts?: (activeData: Record<string, unknown>) => boolean;
  /** Not draggable (e.g. while renaming in place). */
  disabled?: boolean;
}

type DragAttributes = ReturnType<typeof useDraggable>["attributes"];
type DragListeners = ReturnType<typeof useDraggable>["listeners"];

/** What {@link useReorderRow} gives the row. */
export interface ReorderRow {
  /** The row element's ref: draggable and drop target at once. */
  setNodeRef: (el: HTMLElement | null) => void;
  /** dnd-kit's attributes, for the row (its role and tabIndex are the row's own). */
  attributes: DragAttributes;
  /** dnd-kit's listeners, for the row. */
  listeners: DragListeners;
  /** The row is being dragged. */
  dragging: boolean;
  /** A drag the row takes is over it: it shows where the dragged row lands. */
  reorderOver: boolean;
  /** {@link reorderRowClassName} of the two. */
  className: string;
}

/**
 * Make a row reorderable by drag: draggable, and a drop target for its
 * siblings. Use it inside a `ReorderList` (`components/ui/ReorderList.tsx`, flat lists) or a tree's own
 * `DndContext` whose drag-end handler applies {@link dropReorderMove}.
 */
export function useReorderRow({
  id,
  type,
  data,
  accepts,
  disabled,
}: ReorderRowOptions): ReorderRow {
  const dragData = { type, ...data };
  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({ id, data: dragData, disabled });
  const {
    setNodeRef: setDropRef,
    isOver,
    active,
  } = useDroppable({
    id,
    data: dragData,
  });
  const activeData = active?.data.current as Record<string, unknown> | undefined;
  const reorderOver =
    isOver &&
    !isDragging &&
    activeData?.type === type &&
    active?.id !== id &&
    (accepts ? accepts(activeData) : true);
  const setNodeRef = useCallback(
    (el: HTMLElement | null) => {
      setDragRef(el);
      setDropRef(el);
    },
    [setDragRef, setDropRef]
  );
  return {
    setNodeRef,
    attributes: pointerDragAttributes(attributes),
    listeners,
    dragging: isDragging,
    reorderOver,
    className: reorderRowClassName({ dragging: isDragging, reorderOver }),
  };
}

type AnyFn = (...args: unknown[]) => void;

/**
 * A row's own props with the reorder row's drag props merged in: dnd-kit's
 * attributes (without the role and tabIndex the row sets itself, a roving
 * `treeitem`) and listeners. Handlers both sides set are both called, drag
 * first, so a menu trigger's own `onPointerDown` keeps working. Without a
 * reorder row the props come back as they are.
 */
export function withReorderProps<P extends object>(row: ReorderRow | undefined, props: P): P {
  if (!row) return props;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the row's own role and tab stop win
  const { role, tabIndex, ...attributes } = row.attributes;
  const drag: Record<string, unknown> = { ...attributes, ...row.listeners };
  const out: Record<string, unknown> = { ...drag };
  for (const [key, value] of Object.entries(props)) {
    const prev = drag[key];
    out[key] =
      typeof prev === "function" && typeof value === "function"
        ? (...args: unknown[]) => {
            (prev as AnyFn)(...args);
            (value as AnyFn)(...args);
          }
        : value;
  }
  return out as P;
}

/** What {@link useListMoves} gives a flat list. */
export interface ListMoves {
  /** Whether the item can move one row up (`-1`) or down (`1`) among the shown rows. */
  canMoveBy: (id: string, delta: -1 | 1) => boolean;
  /** Move the item one shown row up or down, store it, and say where it went. */
  moveBy: (id: string, delta: -1 | 1) => void;
  /** Apply a drop's move (from `ReorderList`). */
  onReorder: (move: ReorderMove) => void;
}

/** Options of {@link useListMoves}. */
export interface ListMovesOptions<T extends { id: string }> {
  /** The rows the list shows, in order (a search may hide some). */
  visible: readonly T[];
  /** The list's full stored order: what the store reorders. */
  all: readonly T[];
  /** The list's `reorder*(oldIndex, newIndex)` store action. */
  reorder: (oldIndex: number, newIndex: number) => unknown;
  /** The item's name, for the screen-reader announcement. */
  nameOf: (item: T) => string;
}

/**
 * The key and menu moves of a flat list with a user order (#7906): one row up
 * or down among the rows it shows, as a move in its full stored order, so
 * every list moves the same way. Pair it with `useFlatRovingNav`'s `onMove`,
 * the row menu's `MoveMenuItems` and a `ReorderList`.
 */
export function useListMoves<T extends { id: string }>({
  visible,
  all,
  reorder,
  nameOf,
}: ListMovesOptions<T>): ListMoves {
  return useMemo(
    () => ({
      canMoveBy: (id, delta) => neighbourReorderMove(id, delta, visible, all) !== null,
      moveBy: (id, delta) => {
        const move = neighbourReorderMove(id, delta, visible, all);
        if (!move) return;
        reorder(move.oldIndex, move.newIndex);
        const position = visible.findIndex((item) => item.id === id) + delta;
        announceReorder(nameOf(all[move.oldIndex]), position + 1, visible.length);
      },
      onReorder: (move) => {
        reorder(move.oldIndex, move.newIndex);
      },
    }),
    [visible, all, reorder, nameOf]
  );
}

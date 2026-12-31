/**
 * The layout designer's tab drags (#9947): a tab row is dragged by its handle
 * and is a drop target for the other tabs (the shared `useReorderRow`); a
 * panel's tab list takes a drop too, so a tab can land in an empty panel.
 */

import { pointerWithin, type CollisionDetection } from "@dnd-kit/core";
import type { WorkspaceLayoutNode } from "@/types/workspace";
import { getWorkspaceLeaves } from "@/utils/workspaceLayout";
import type { LayoutTabSlot } from "@/utils/workspaceLayoutArrange";

/** The drag type of a layout designer tab row. */
export const LAYOUT_TAB_DRAG_TYPE = "layout-tab";

/** The drop type of a layout designer panel's tab list. */
export const LAYOUT_PANEL_DROP_TYPE = "layout-panel";

/** A tab row's drag id. */
export function layoutTabDragId(slot: LayoutTabSlot): string {
  return `layout-tab:${slot.leaf}:${slot.tab}`;
}

/** A panel's drop id. */
export function layoutPanelDropId(leaf: number): string {
  return `layout-panel:${leaf}`;
}

/** The drag data of a tab row or a panel, as dnd-kit hands it back. */
type DragData = Record<string, unknown> | undefined;

function slotOf(data: DragData): LayoutTabSlot | null {
  if (data?.type !== LAYOUT_TAB_DRAG_TYPE) return null;
  const { leaf, tab } = data;
  return typeof leaf === "number" && typeof tab === "number" ? { leaf, tab } : null;
}

/**
 * The move a drop makes: a tab dropped on another tab takes its place (in its
 * panel, before it); dropped on a panel it goes last there. `null` for a drag
 * that is no layout tab, a drop on nothing or on the tab itself.
 */
export function layoutTabDrop(
  layout: WorkspaceLayoutNode,
  active: DragData,
  over: DragData
): { from: LayoutTabSlot; to: LayoutTabSlot } | null {
  const from = slotOf(active);
  if (!from || !over) return null;
  const onTab = slotOf(over);
  if (onTab) {
    if (onTab.leaf === from.leaf && onTab.tab === from.tab) return null;
    return { from, to: onTab };
  }
  if (over.type !== LAYOUT_PANEL_DROP_TYPE || typeof over.leaf !== "number") return null;
  const panel = getWorkspaceLeaves(layout)[over.leaf];
  if (!panel) return null;
  // Its own panel: last means its last index; another: after its last tab.
  const last = over.leaf === from.leaf ? panel.tabs.length - 1 : panel.tabs.length;
  if (over.leaf === from.leaf && last === from.tab) return null;
  return { from, to: { leaf: over.leaf, tab: last } };
}

/**
 * Pointer-within, preferring a tab row over the panel around it: the pointer
 * is inside both, and the row says where in the panel the tab lands.
 */
export const layoutTabCollision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  const onTab = hits.find(
    (hit) => hit.data?.droppableContainer?.data.current?.type === LAYOUT_TAB_DRAG_TYPE
  );
  return onTab ? [onTab] : hits;
};

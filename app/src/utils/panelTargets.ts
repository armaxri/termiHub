/**
 * Where a tab can move, and which panel a closing split merges into (#6750).
 *
 * The tab menu's "Move to panel ▸" lists the group's other panels by where
 * they sit ("Right", "Bottom left"), with the active tab of each, so the user
 * can pick one without dragging. Closing a split offers to merge its tabs into
 * the neighbour that takes its space instead of ending their sessions.
 */
import type { LeafPanel, PanelNode } from "@/types/terminal";
import type { FocusDirection } from "@/types/generated/FocusDirection";
import { findAdjacentLeaf, findLeaf, getAllLeaves } from "@/utils/panelTree";

/** A panel's box in the group's layout, as fractions (0–1) of the whole area. */
export interface PanelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Another panel a tab can move into. */
export interface PanelMoveTarget {
  panelId: string;
  /** Where the panel sits: "Right", "Top left", or "Pane 3" when that is ambiguous. */
  place: string;
  /** Title of the panel's active tab, `null` for an empty panel. */
  activeTitle: string | null;
  /**
   * The direction whose "Move tab to panel" key moves the tab here — the panel
   * is its neighbour that way (#7173). Absent when no direction key reaches it.
   */
  direction?: FocusDirection;
}

const MOVE_DIRECTIONS: readonly FocusDirection[] = ["left", "right", "up", "down"];

/** Each leaf's box, from the split directions and their sizes (equal when unset). */
export function panelRects(root: PanelNode): Map<string, PanelRect> {
  const rects = new Map<string, PanelRect>();
  const walk = (node: PanelNode, rect: PanelRect) => {
    if (node.type === "leaf") {
      rects.set(node.id, rect);
      return;
    }
    const count = node.children.length;
    const sizes =
      node.sizes && node.sizes.length === count ? node.sizes : node.children.map(() => 100 / count);
    const total = sizes.reduce((a, b) => a + b, 0) || 1;
    let offset = 0;
    node.children.forEach((child, i) => {
      const share = sizes[i] / total;
      const childRect =
        node.direction === "horizontal"
          ? { x: rect.x + offset * rect.w, y: rect.y, w: share * rect.w, h: rect.h }
          : { x: rect.x, y: rect.y + offset * rect.h, w: rect.w, h: share * rect.h };
      offset += share;
      walk(child, childRect);
    });
  };
  walk(root, { x: 0, y: 0, w: 1, h: 1 });
  return rects;
}

/**
 * "Top left", "Right", "Bottom", "Middle": which edges of the area a box
 * touches. A box on the left edge only is "left"; one touching both or neither
 * side has no left/right part. A box that touches no edge on either axis is
 * "Middle".
 */
export function placeName(rect: PanelRect): string {
  const EPS = 1e-6;
  const side = (start: number, size: number, low: string, high: string) => {
    const atStart = start <= EPS;
    const atEnd = start + size >= 1 - EPS;
    if (atStart && !atEnd) return low;
    if (atEnd && !atStart) return high;
    return "";
  };
  const vertical = side(rect.y, rect.h, "top", "bottom");
  const horizontal = side(rect.x, rect.w, "left", "right");
  const name = [vertical, horizontal].filter(Boolean).join(" ") || "middle";
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** A panel's place name; "Pane N" (reading order) when another panel has the same one. */
function placeNames(root: PanelNode): Map<string, string> {
  const leaves = getAllLeaves(root);
  const rects = panelRects(root);
  const names = leaves.map((leaf) => placeName(rects.get(leaf.id)!));
  return new Map(
    leaves.map((leaf, i) => [
      leaf.id,
      names.filter((n) => n === names[i]).length > 1 ? `Pane ${i + 1}` : names[i],
    ])
  );
}

/**
 * The group's other panels, in reading order, for "Move to panel ▸". Empty
 * with one panel, or when `fromPanelId` is not in `root`.
 */
export function panelMoveTargets(root: PanelNode, fromPanelId: string): PanelMoveTarget[] {
  if (!findLeaf(root, fromPanelId)) return [];
  const names = placeNames(root);
  const neighbours = new Map<string, FocusDirection>();
  for (const dir of MOVE_DIRECTIONS) {
    const leaf = findAdjacentLeaf(root, fromPanelId, dir);
    if (leaf && !neighbours.has(leaf.id)) neighbours.set(leaf.id, dir);
  }
  return getAllLeaves(root)
    .filter((leaf) => leaf.id !== fromPanelId)
    .map((leaf) => {
      const direction = neighbours.get(leaf.id);
      return {
        panelId: leaf.id,
        place: names.get(leaf.id)!,
        activeTitle: leaf.tabs.find((t) => t.id === leaf.activeTabId)?.title ?? null,
        ...(direction ? { direction } : {}),
      };
    });
}

/** The place name of `panelId` ("Right", "Pane 2"), or `null` when it is not in `root`. */
export function panelPlace(root: PanelNode, panelId: string): string | null {
  return placeNames(root).get(panelId) ?? null;
}

/** The leaf on the given side of a subtree: its last-focused one, else the edge. */
function nearestLeaf(node: PanelNode, side: "first" | "last"): LeafPanel {
  if (node.type === "leaf") return node;
  if (node.lastActiveLeafId) {
    const remembered = findLeaf(node, node.lastActiveLeafId);
    if (remembered) return remembered;
  }
  return nearestLeaf(node.children[side === "first" ? 0 : node.children.length - 1], side);
}

/**
 * The panel a closing `leafId` merges into: the neighbour in its split that
 * takes its space (the one before it, else the one after). `null` when it is
 * the only panel.
 */
export function mergeTargetLeaf(root: PanelNode, leafId: string): LeafPanel | null {
  if (root.type === "leaf") return null;
  const index = root.children.findIndex((c) => c.type === "leaf" && c.id === leafId);
  if (index >= 0) {
    const before = root.children[index - 1];
    if (before) return nearestLeaf(before, "last");
    const after = root.children[index + 1];
    return after ? nearestLeaf(after, "first") : null;
  }
  for (const child of root.children) {
    if (child.type === "split" && findLeaf(child, leafId)) return mergeTargetLeaf(child, leafId);
  }
  return null;
}

import { LeafPanel, PanelNode, SplitContainer, DropEdge, TabGroup } from "@/types/terminal";
import type { FocusDirection } from "@/types/generated/FocusDirection";
import { newId } from "@/services/transport/ids";

// Generated from the Rust `FocusDirection` (crates/core/src/layout/panel_tree.rs) via ts-rs (#3088).
export type { FocusDirection };

/** Total number of tabs across every leaf of a panel tree. */
export function countTabsInTree(root: PanelNode): number {
  return getAllLeaves(root).reduce((n, leaf) => n + leaf.tabs.length, 0);
}

/**
 * Whether a native window holds zero tabs across every tab group — the
 * empty-window first-class state (#1902). The active group's live tree is passed
 * separately (it is authoritative over the stale copy stored in `tabGroups`);
 * inactive groups use their stored `rootPanel`.
 */
export function isWindowEmpty(
  activeRootPanel: PanelNode,
  tabGroups: TabGroup[],
  activeTabGroupId: string | null
): boolean {
  if (countTabsInTree(activeRootPanel) > 0) return false;
  return tabGroups
    .filter((g) => g.id !== activeTabGroupId)
    .every((g) => countTabsInTree(g.rootPanel) === 0);
}

/** Normalize an array of sizes so they sum to exactly 100. */
export function normalizeSizes(sizes: number[]): number[] {
  const total = sizes.reduce((a, b) => a + b, 0);
  if (total === 0) return sizes.map(() => 100 / sizes.length);
  return sizes.map((s) => (s / total) * 100);
}

/** Generate a unique panel ID (a prefixed ULID). */
export function generatePanelId(): string {
  return newId("panel");
}

/** Create a new empty leaf panel. */
export function createLeafPanel(): LeafPanel {
  return { type: "leaf", id: generatePanelId(), tabs: [], activeTabId: null };
}

/** Find a leaf by ID. */
export function findLeaf(root: PanelNode, leafId: string): LeafPanel | null {
  if (root.type === "leaf") {
    return root.id === leafId ? root : null;
  }
  for (const child of root.children) {
    const found = findLeaf(child, leafId);
    if (found) return found;
  }
  return null;
}

/** Find the leaf containing a specific tab. */
export function findLeafByTab(root: PanelNode, tabId: string): LeafPanel | null {
  if (root.type === "leaf") {
    return root.tabs.some((t) => t.id === tabId) ? root : null;
  }
  for (const child of root.children) {
    const found = findLeafByTab(child, tabId);
    if (found) return found;
  }
  return null;
}

/**
 * Resolve the session ID of the terminal tab currently shown in a leaf panel.
 *
 * Returns null when the panel is empty, its active tab is not a terminal, or the
 * terminal has not connected yet. Used to route OS file drops to the session of the
 * pane under the cursor so each pane is its own drop target.
 */
export function getPanelActiveSessionId(panel: LeafPanel): string | null {
  const activeTab = panel.tabs.find((t) => t.id === panel.activeTabId);
  if (!activeTab || activeTab.contentType !== "terminal") return null;
  return activeTab.sessionId ?? null;
}

/** Get a flat list of all leaves in the tree. */
export function getAllLeaves(root: PanelNode): LeafPanel[] {
  if (root.type === "leaf") return [root];
  const result: LeafPanel[] = [];
  for (const child of root.children) {
    result.push(...getAllLeaves(child));
  }
  return result;
}

/** Immutably update a single leaf by ID. */
export function updateLeaf(
  root: PanelNode,
  leafId: string,
  updater: (leaf: LeafPanel) => LeafPanel
): PanelNode {
  if (root.type === "leaf") {
    return root.id === leafId ? updater(root) : root;
  }
  return {
    ...root,
    children: root.children.map((child) => updateLeaf(child, leafId, updater)),
  };
}

/**
 * Remove a leaf from the tree and unwrap single-child splits.
 * Returns null if the removed leaf was the root.
 *
 * The removed child's size goes to its merge neighbour alone (the sibling
 * before it, else the one after; #8863), matching `mergeTargetLeaf`. Every
 * other sibling keeps its size. A nested neighbour split takes the whole share
 * in its own slot.
 */
export function removeLeaf(root: PanelNode, leafId: string): PanelNode | null {
  if (root.type === "leaf") {
    return root.id === leafId ? null : root;
  }

  const results: (PanelNode | null)[] = root.children.map((child) => removeLeaf(child, leafId));
  const newChildren = results.filter((child): child is PanelNode => child !== null);

  if (newChildren.length === 0) return null;
  if (newChildren.length === 1) return newChildren[0];

  let newSizes: number[] | undefined;
  if (root.sizes) {
    const grown = results.map((_, i) => root.sizes![i] ?? 0);
    let removedSize = 0;
    results.forEach((result, i) => {
      if (result !== null) return;
      const size = grown[i];
      removedSize += size;
      const target = neighbourIndex(results, i);
      if (target !== null) grown[target] += size;
    });
    newSizes = grown.filter((_, i) => results[i] !== null);
    if (removedSize > 0) newSizes = normalizeSizes(newSizes);
  }

  return { ...root, children: newChildren, ...(newSizes ? { sizes: newSizes } : {}) };
}

/** The kept sibling that absorbs removed index `i`: the nearest before, else after. */
function neighbourIndex(results: (PanelNode | null)[], i: number): number | null {
  for (let j = i - 1; j >= 0; j--) if (results[j] !== null) return j;
  for (let j = i + 1; j < results.length; j++) if (results[j] !== null) return j;
  return null;
}

/**
 * Split a leaf by wrapping it in a SplitContainer with a new leaf.
 * If the parent already splits in the same direction, inserts as sibling instead of nesting.
 *
 * `newSplitId`, when supplied, becomes the id of the wrapping SplitContainer that
 * is created when the target leaf is wrapped (rather than minting one). This lets
 * the optimistic split and the authoritative `layout.split` produce byte-identical
 * container ids, eliminating the optimistic→authoritative id churn (#2708). It is
 * ignored on the sibling-insert path (no new container is created).
 */
export function splitLeaf(
  root: PanelNode,
  targetId: string,
  newLeaf: LeafPanel,
  direction: "horizontal" | "vertical",
  position: "before" | "after",
  newSplitId?: string
): PanelNode {
  if (root.type === "leaf") {
    if (root.id !== targetId) return root;
    const children = position === "before" ? [newLeaf, root] : [root, newLeaf];
    return {
      type: "split",
      id: newSplitId ?? generatePanelId(),
      direction,
      children,
    };
  }

  // Check if target is a direct child and directions match — insert as sibling
  const targetIndex = root.children.findIndex((c) => c.type === "leaf" && c.id === targetId);
  if (targetIndex !== -1 && root.direction === direction) {
    const insertIdx = position === "before" ? targetIndex : targetIndex + 1;
    const newChildren = [...root.children];
    newChildren.splice(insertIdx, 0, newLeaf);
    // Recalculate sizes: halve the target child's size for the new sibling
    let newSizes: number[] | undefined;
    if (root.sizes) {
      newSizes = [...root.sizes];
      const halfSize = newSizes[targetIndex] / 2;
      newSizes[targetIndex] = halfSize;
      newSizes.splice(insertIdx, 0, halfSize);
    }
    return { ...root, children: newChildren, ...(newSizes ? { sizes: newSizes } : {}) };
  }

  // Recurse into children
  return {
    ...root,
    children: root.children.map((child) =>
      splitLeaf(child, targetId, newLeaf, direction, position, newSplitId)
    ),
  };
}

/** Flatten same-direction nesting and unwrap single-child containers. */
export function simplifyTree(root: PanelNode): PanelNode {
  if (root.type === "leaf") return root;

  // First simplify children
  const simplified = root.children.map(simplifyTree);

  // Flatten children that split in the same direction. When flattening, the
  // parent size slot allotted to the nested split is subdivided among its
  // hoisted grandchildren so `sizes` stays aligned with `children` and keeps
  // summing to 100 (SplitView reads sizes by child index).
  const flattened: PanelNode[] = [];
  const flattenedSizes: number[] = [];
  simplified.forEach((child, i) => {
    const slotSize = root.sizes?.[i] ?? 100 / simplified.length;
    if (child.type === "split" && child.direction === root.direction) {
      const inner =
        child.sizes && child.sizes.length === child.children.length
          ? child.sizes
          : child.children.map(() => 100 / child.children.length);
      const innerTotal = inner.reduce((a, b) => a + b, 0) || child.children.length;
      child.children.forEach((grandchild, j) => {
        flattened.push(grandchild);
        flattenedSizes.push((slotSize * (inner[j] ?? 0)) / innerTotal);
      });
    } else {
      flattened.push(child);
      flattenedSizes.push(slotSize);
    }
  });

  if (flattened.length === 0) return createLeafPanel();
  if (flattened.length === 1) return flattened[0];

  // Preserve the "no sizes" contract: only attach sizes when the parent had them.
  const sizes = root.sizes ? normalizeSizes(flattenedSizes) : undefined;
  return { ...root, children: flattened, ...(sizes ? { sizes } : {}) };
}

/**
 * Minimum share of the whole window a pane may occupy and still be considered
 * usable, expressed as a percentage. A split halves the target pane's share, so
 * a pane must hold at least twice this before it can be split without producing
 * an unusable sliver. Kept below SplitView's per-container resize floor
 * (`minSize={10}`) so ordinary multi-pane layouts are never blocked — only
 * degenerate slivers are.
 */
export const MIN_USABLE_PANE_PERCENT = 5;

/**
 * Effective share (0–100) of the whole window occupied by a leaf, obtained by
 * multiplying the size slot at each ancestor split along the path to the leaf.
 * A container without explicit `sizes` divides its space evenly. Returns 0 when
 * the leaf is not in the tree.
 */
export function leafSizePercent(root: PanelNode, leafId: string): number {
  const path = buildPath(root, leafId);
  if (path === null) return 0;
  let pct = 100;
  for (const { node, childIndex } of path) {
    const sizes = node.sizes;
    let slotFraction: number;
    if (sizes && sizes.length === node.children.length) {
      const total = sizes.reduce((a, b) => a + b, 0);
      slotFraction = total > 0 ? (sizes[childIndex] ?? 0) / total : 1 / node.children.length;
    } else {
      slotFraction = 1 / node.children.length;
    }
    pct *= slotFraction;
  }
  return pct;
}

/**
 * Whether a leaf can be split without producing a pane below the minimum usable
 * size. A split halves the target's share, so it is blocked when half the leaf's
 * current share would fall below {@link MIN_USABLE_PANE_PERCENT}. A missing leaf
 * is treated as un-splittable. This is the soft guard behind the split actions:
 * callers no-op the split and surface a recoverable notice.
 */
export function canSplitLeaf(root: PanelNode, leafId: string): boolean {
  if (!findLeaf(root, leafId)) return false;
  return leafSizePercent(root, leafId) / 2 >= MIN_USABLE_PANE_PERCENT;
}

/** Convert a DropEdge to split direction and position, or null for center. */
export function edgeToSplit(
  edge: DropEdge
): { direction: "horizontal" | "vertical"; position: "before" | "after" } | null {
  switch (edge) {
    case "left":
      return { direction: "horizontal", position: "before" };
    case "right":
      return { direction: "horizontal", position: "after" };
    case "top":
      return { direction: "vertical", position: "before" };
    case "bottom":
      return { direction: "vertical", position: "after" };
    case "center":
      return null;
  }
}

/**
 * Build the path from root to a leaf, returning the list of ancestor nodes
 * and the child index at each level.
 */
function buildPath(
  root: PanelNode,
  leafId: string
): { node: SplitContainer; childIndex: number }[] | null {
  if (root.type === "leaf") {
    return root.id === leafId ? [] : null;
  }
  for (let i = 0; i < root.children.length; i++) {
    const sub = buildPath(root.children[i], leafId);
    if (sub !== null) {
      return [{ node: root, childIndex: i }, ...sub];
    }
  }
  return null;
}

/**
 * Mark every ancestor SplitContainer of the given leaf with `lastActiveLeafId`.
 * Returns a new tree (immutable). If the leaf is not found, returns the tree unchanged.
 */
export function markActiveLeaf(root: PanelNode, leafId: string): PanelNode {
  if (root.type === "leaf") return root;

  let changed = false;
  const newChildren = root.children.map((child) => {
    const updated = markActiveLeaf(child, leafId);
    if (updated !== child) changed = true;
    return updated;
  });

  // Check if the leaf is somewhere in this subtree
  const containsLeaf = findLeaf(root, leafId) !== null;
  if (!containsLeaf) {
    return changed ? { ...root, children: newChildren } : root;
  }

  // Update lastActiveLeafId if it changed
  if (root.lastActiveLeafId === leafId && !changed) return root;
  return { ...root, children: newChildren, lastActiveLeafId: leafId };
}

/** Get the first leaf by walking into the first/last child recursively. */
function edgeLeaf(node: PanelNode, side: "first" | "last"): LeafPanel {
  if (node.type === "leaf") return node;
  const idx = side === "first" ? 0 : node.children.length - 1;
  return edgeLeaf(node.children[idx], side);
}

/**
 * Return the preferred leaf when entering a subtree: if the node has a
 * `lastActiveLeafId` that still exists in the subtree, return that leaf.
 * Otherwise fall back to the edge leaf (first or last).
 */
function preferredLeaf(node: PanelNode, fallbackSide: "first" | "last"): LeafPanel {
  if (node.type === "leaf") return node;
  if (node.lastActiveLeafId) {
    const remembered = findLeaf(node, node.lastActiveLeafId);
    if (remembered) return remembered;
  }
  return edgeLeaf(node, fallbackSide);
}

/**
 * Find the adjacent leaf panel in the given direction.
 * Returns null if there is no panel in that direction.
 *
 * When entering a subtree, prefers the last-focused leaf within that subtree
 * (via `lastActiveLeafId`), falling back to the nearest edge leaf.
 *
 * - left/right navigate across horizontal splits
 * - up/down navigate across vertical splits
 */
export function findAdjacentLeaf(
  root: PanelNode,
  currentLeafId: string,
  direction: FocusDirection
): LeafPanel | null {
  const path = buildPath(root, currentLeafId);
  if (!path) return null;

  // Determine which split axis and which direction along it
  const axis: "horizontal" | "vertical" =
    direction === "left" || direction === "right" ? "horizontal" : "vertical";
  const delta = direction === "right" || direction === "down" ? 1 : -1;

  // Walk up the path to find the nearest ancestor split matching the axis
  for (let i = path.length - 1; i >= 0; i--) {
    const { node: split, childIndex } = path[i];
    if (split.direction !== axis) continue;

    const siblingIndex = childIndex + delta;
    if (siblingIndex < 0 || siblingIndex >= split.children.length) continue;

    // Walk into the sibling subtree, preferring the last-focused leaf
    const fallbackSide = delta > 0 ? "first" : "last";
    return preferredLeaf(split.children[siblingIndex], fallbackSide);
  }

  return null;
}

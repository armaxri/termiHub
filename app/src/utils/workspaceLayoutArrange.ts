/**
 * The layout designer's arrange and repair moves (#9947): move a tab within
 * its panel or to another panel, and point a tab at another connection.
 * Panels are numbered depth-first, as `getWorkspaceLeaves` lists them.
 */

import type { WorkspaceLayoutNode, WorkspaceLeafNode, WorkspaceTabDef } from "@/types/workspace";
import { applyReorderMove } from "@/hooks/useListReorder";
import { getWorkspaceLeaves } from "@/utils/workspaceLayout";

/** A tab's place in a layout: its panel's depth-first index and its index there. */
export interface LayoutTabSlot {
  leaf: number;
  tab: number;
}

/** `node` with each panel replaced by `fn(panel, index)`; untouched branches keep their identity. */
function mapLeaves(
  node: WorkspaceLayoutNode,
  fn: (leaf: WorkspaceLeafNode, index: number) => WorkspaceLeafNode
): WorkspaceLayoutNode {
  let index = 0;
  const walk = (n: WorkspaceLayoutNode): WorkspaceLayoutNode => {
    if (n.type === "leaf") return fn(n, index++);
    const children = n.children.map(walk);
    return children.every((c, i) => c === n.children[i]) ? n : { ...n, children };
  };
  return walk(node);
}

/**
 * Move the tab at `from` to `to`: within one panel `to.tab` is its new index
 * (the shared list move, `applyReorderMove`); in another panel it goes in
 * before the tab at `to.tab`, or last when that is past the end. The tab keeps
 * every setting. An unknown slot or a move to the same place returns `node`.
 */
export function moveTabInLayout(
  node: WorkspaceLayoutNode,
  from: LayoutTabSlot,
  to: LayoutTabSlot
): WorkspaceLayoutNode {
  const leaves = getWorkspaceLeaves(node);
  const source = leaves[from.leaf];
  const target = leaves[to.leaf];
  const moved = source?.tabs[from.tab];
  if (!moved || !target) return node;
  if (from.leaf === to.leaf) {
    const newIndex = Math.min(Math.max(to.tab, 0), source.tabs.length - 1);
    if (newIndex === from.tab) return node;
    const tabs = applyReorderMove(source.tabs, { oldIndex: from.tab, newIndex });
    return mapLeaves(node, (l, i) => (i === from.leaf ? { ...l, tabs } : l));
  }
  const at = Math.min(Math.max(to.tab, 0), target.tabs.length);
  return mapLeaves(node, (l, i) => {
    if (i === from.leaf) return { ...l, tabs: l.tabs.filter((_, t) => t !== from.tab) };
    if (i === to.leaf) return { ...l, tabs: [...l.tabs.slice(0, at), moved, ...l.tabs.slice(at)] };
    return l;
  });
}

/**
 * Where the move keys take the tab at `from` (#9947): one place up (`-1`) or
 * down (`1`) in its panel; past its panel's start to the end of the panel
 * before, past its end to the start of the next one. `null` at the very
 * first or last place, or for an unknown slot.
 */
export function keyMoveTarget(
  node: WorkspaceLayoutNode,
  from: LayoutTabSlot,
  delta: -1 | 1
): LayoutTabSlot | null {
  const leaves = getWorkspaceLeaves(node);
  const panel = leaves[from.leaf];
  if (!panel || !panel.tabs[from.tab]) return null;
  const next = from.tab + delta;
  if (next >= 0 && next < panel.tabs.length) return { leaf: from.leaf, tab: next };
  const neighbour = leaves[from.leaf + delta];
  if (!neighbour) return null;
  return { leaf: from.leaf + delta, tab: delta === -1 ? neighbour.tabs.length : 0 };
}

/**
 * `tab` pointed at the connection `picked` names (its saved connection, agent
 * definition or inline config), keeping its title and settings (#9947). The
 * pick's title is used only when the tab had none. The command is dropped, as
 * when a deleted connection's open tab takes a pick (`buildReplacementTab`):
 * it was written for the connection that is gone. So is the background-session
 * mark, which belonged to that connection's session.
 */
export function repointTab(tab: WorkspaceTabDef, picked: WorkspaceTabDef): WorkspaceTabDef {
  const {
    connectionRef: _ref,
    inlineConfig: _inline,
    inlineConfigUnconfirmed: _unconfirmed,
    agentRef: _agent,
    initialCommand: _command,
    pendingInitialCommand: _pending,
    backgroundSession: _background,
    title,
    ...kept
  } = tab;
  const next: WorkspaceTabDef = { ...kept };
  if (picked.connectionRef !== undefined) next.connectionRef = picked.connectionRef;
  if (picked.agentRef !== undefined) next.agentRef = picked.agentRef;
  if (picked.inlineConfig !== undefined) next.inlineConfig = picked.inlineConfig;
  const nextTitle = title ?? picked.title;
  if (nextTitle !== undefined) next.title = nextTitle;
  return next;
}

/** `node` with the tab at `slot` pointed at `picked` ({@link repointTab}); `node` for an unknown slot. */
export function replaceTabConnection(
  node: WorkspaceLayoutNode,
  slot: LayoutTabSlot,
  picked: WorkspaceTabDef
): WorkspaceLayoutNode {
  const current = getWorkspaceLeaves(node)[slot.leaf]?.tabs[slot.tab];
  if (!current) return node;
  const replaced = repointTab(current, picked);
  return mapLeaves(node, (l, i) =>
    i === slot.leaf ? { ...l, tabs: l.tabs.map((t, j) => (j === slot.tab ? replaced : t)) } : l
  );
}

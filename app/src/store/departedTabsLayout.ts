/**
 * The layout left behind once tabs of this window moved to another window: a
 * single tab (#1901), a panel or a tab group (#8685), or every tab (#8698).
 * Every window move goes through it. Each departed tab is dropped from
 * whichever tab group holds it and panels it emptied are pruned; a group it
 * emptied goes away too when the caller asks for that.
 */
import type { PanelNode, TabGroup } from "@/types/terminal";
import { findLeaf, getAllLeaves, removeLeaf, simplifyTree, updateLeaf } from "@/utils/panelTree";
import { removeTabFromLeaf } from "./layoutHelpers";

/** The layout fields the removal reads and writes. */
export interface DepartedTabsLayout {
  rootPanel: PanelNode;
  activePanelId: string | null;
  tabGroups: TabGroup[];
  activeTabGroupId: string;
}

/** How the removal treats the tab groups it emptied. */
export interface DepartedTabsOptions {
  /**
   * Drop each tab group the departure left without tabs (a whole group or
   * every tab moved). Unless no group would remain: then the shown group
   * stays, empty, as the window's one group. A one-tab or one-panel move
   * keeps the group.
   */
  dropEmptiedGroups?: boolean;
}

/** `tree` without the departed tabs; emptied panels are pruned, the last one is kept. */
function treeWithoutTabs(tree: PanelNode, departed: ReadonlySet<string>): PanelNode {
  let next = tree;
  for (const leaf of getAllLeaves(tree)) {
    const leaving = leaf.tabs.filter((tab) => departed.has(tab.id));
    if (leaving.length === 0) continue;
    next = updateLeaf(next, leaf.id, (l) =>
      leaving.reduce((acc, tab) => removeTabFromLeaf(acc, tab.id), l)
    );
    const emptied = findLeaf(next, leaf.id);
    if (emptied && emptied.tabs.length === 0 && getAllLeaves(next).length > 1) {
      const removed = removeLeaf(next, leaf.id);
      if (removed) next = simplifyTree(removed);
    }
  }
  return next;
}

/** Whether `tree` holds no tab. */
function isEmptyTree(tree: PanelNode): boolean {
  return getAllLeaves(tree).every((leaf) => leaf.tabs.length === 0);
}

/**
 * `layout` without the tabs in `departed`, across every tab group (the shown
 * group's live tree is `rootPanel`). A group's active panel stays while it
 * exists, else its first panel takes over. Returns `layout` itself when no tab
 * departed.
 */
export function layoutWithoutTabs(
  layout: DepartedTabsLayout,
  departed: ReadonlySet<string>,
  { dropEmptiedGroups = false }: DepartedTabsOptions = {}
): DepartedTabsLayout {
  if (departed.size === 0) return layout;
  const emptied = new Set<string>();
  const groups = layout.tabGroups.map((group) => {
    const isShown = group.id === layout.activeTabGroupId;
    const tree = isShown ? layout.rootPanel : group.rootPanel;
    const rootPanel = treeWithoutTabs(tree, departed);
    if (rootPanel === tree) {
      return isShown ? { ...group, rootPanel, activePanelId: layout.activePanelId } : group;
    }
    if (isEmptyTree(rootPanel)) emptied.add(group.id);
    const leaves = getAllLeaves(rootPanel);
    const groupActive = isShown ? layout.activePanelId : group.activePanelId;
    const activePanelId = leaves.some((leaf) => leaf.id === groupActive)
      ? groupActive
      : (leaves[0]?.id ?? null);
    return { ...group, rootPanel, activePanelId };
  });
  const kept = dropEmptiedGroups ? groups.filter((group) => !emptied.has(group.id)) : groups;
  const tabGroups =
    kept.length > 0 ? kept : groups.filter((group) => group.id === layout.activeTabGroupId);
  const active = tabGroups.find((group) => group.id === layout.activeTabGroupId) ?? tabGroups[0];
  return {
    rootPanel: active.rootPanel,
    activePanelId: active.activePanelId,
    tabGroups,
    activeTabGroupId: active.id,
  };
}

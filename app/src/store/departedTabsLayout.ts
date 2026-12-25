/**
 * The layout left behind once some of this window's tabs moved to another
 * window together (#8698, "Move all tabs to window ▸"): every departed tab is
 * dropped from whichever tab group holds it, panels it emptied are pruned, and
 * a group it emptied goes away while another group still holds tabs.
 */
import type { PanelNode, TabGroup } from "@/types/terminal";
import { getAllLeaves, removeLeaf, simplifyTree, updateLeaf } from "@/utils/panelTree";

/** The layout fields the removal reads and writes. */
export interface DepartedTabsLayout {
  rootPanel: PanelNode;
  activePanelId: string | null;
  tabGroups: TabGroup[];
  activeTabGroupId: string;
}

/** `tree` without the departed tabs; emptied panels are pruned, the last one is kept. */
function treeWithoutTabs(tree: PanelNode, departed: ReadonlySet<string>): PanelNode {
  let next = tree;
  for (const leaf of getAllLeaves(tree)) {
    const tabs = leaf.tabs.filter((tab) => !departed.has(tab.id));
    if (tabs.length === leaf.tabs.length) continue;
    if (tabs.length === 0 && getAllLeaves(next).length > 1) {
      const removed = removeLeaf(next, leaf.id);
      if (removed) {
        next = simplifyTree(removed);
        continue;
      }
    }
    const activeTabId =
      leaf.activeTabId && tabs.some((tab) => tab.id === leaf.activeTabId)
        ? leaf.activeTabId
        : (tabs[tabs.length - 1]?.id ?? null);
    next = updateLeaf(next, leaf.id, (l) => ({
      ...l,
      tabs: tabs.map((tab) => ({ ...tab, isActive: tab.id === activeTabId })),
      activeTabId,
    }));
  }
  return next;
}

/** Whether `tree` holds no tab. */
function isEmptyTree(tree: PanelNode): boolean {
  return getAllLeaves(tree).every((leaf) => leaf.tabs.length === 0);
}

/**
 * `layout` without the tabs in `departed`, across every tab group (the active
 * group's live tree is `rootPanel`). A group left without tabs is dropped,
 * unless no group keeps any: then the active group stays, empty, as the
 * window's one group. Returns `layout` itself when no tab departed.
 */
export function layoutWithoutTabs(
  layout: DepartedTabsLayout,
  departed: ReadonlySet<string>
): DepartedTabsLayout {
  if (departed.size === 0) return layout;
  const groups = layout.tabGroups.map((group) => {
    const tree = group.id === layout.activeTabGroupId ? layout.rootPanel : group.rootPanel;
    const rootPanel = treeWithoutTabs(tree, departed);
    const leaves = getAllLeaves(rootPanel);
    const activePanelId = leaves.some((leaf) => leaf.id === group.activePanelId)
      ? group.activePanelId
      : (leaves[0]?.id ?? null);
    return { ...group, rootPanel, activePanelId };
  });
  const kept = groups.filter((group) => !isEmptyTree(group.rootPanel));
  const tabGroups =
    kept.length > 0 ? kept : groups.filter((group) => group.id === layout.activeTabGroupId);
  const active = tabGroups.find((group) => group.id === layout.activeTabGroupId) ?? tabGroups[0];
  const leaves = getAllLeaves(active.rootPanel);
  const activePanelId =
    active.id === layout.activeTabGroupId && leaves.some((leaf) => leaf.id === layout.activePanelId)
      ? layout.activePanelId
      : active.activePanelId;
  return {
    rootPanel: active.rootPanel,
    activePanelId,
    tabGroups: tabGroups.map((group) =>
      group.id === active.id ? { ...group, activePanelId } : group
    ),
    activeTabGroupId: active.id,
  };
}

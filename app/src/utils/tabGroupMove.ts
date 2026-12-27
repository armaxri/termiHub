/**
 * Move a tab to another tab group without dragging it (#9418): the tab menu's
 * "Move to tab group ▸" and the palette's "Move tab to tab group…" both call
 * {@link moveTabToTabGroup}, which does what a drop on a group's chip or on the
 * "New tab group" control does (`moveTabToGroup` / `addTabGroupWithTab`), then
 * shows the target group with the moved tab active and focused, and says so
 * through the shared live region.
 */
import { useAppStore } from "@/store/appStore";
import {
  getActivePanelId,
  getActiveTabGroupId,
  getLayoutRenderTree,
  getLayoutTabGroups,
} from "@/store/layoutSelectors";
import { announce } from "@/services/announcer";
import type { TabGroup } from "@/types/terminal";
import { findLeaf, getAllLeaves } from "@/utils/panelTree";

/** Where a tab moves: an existing tab group, or a new one. */
export type TabGroupMoveTarget = { kind: "new" } | { kind: "existing"; groupId: string };

/** What a "Move to tab group" picker shows of a group: its name and colour dot. */
export type TabGroupChoice = Pick<TabGroup, "id" | "name" | "color">;

/** The tab groups a tab of the shown group can move to: every other one, in strip order. */
export function tabGroupMoveTargets(
  groups: readonly TabGroup[],
  activeGroupId: string | null
): TabGroupChoice[] {
  return groups
    .filter((g) => g.id !== activeGroupId)
    .map(({ id, name, color }) => (color ? { id, name, color } : { id, name }));
}

/** What the live region says after a move (#9418). */
export function movedToGroupAnnouncement(tabTitle: string, groupName: string): string {
  return `Moved “${tabTitle}” to group “${groupName}”`;
}

/** Ask the terminal of `tabId` to take focus (a no-op for other tabs). */
function focusTab(tabId: string): void {
  window.dispatchEvent(new CustomEvent("termihub:focus-terminal", { detail: { tabId } }));
}

/**
 * Move `tabId` from the shown group's panel `fromPanelId` into `target`: the
 * end of an existing group's first panel, or a new group of its own. The
 * target group becomes the shown one, the tab is active and focused there and
 * keeps its session. Returns whether it moved; `false` when the tab is not in
 * that panel of the shown group or the target group is the shown one or gone.
 */
export function moveTabToTabGroup(
  tabId: string,
  fromPanelId: string,
  target: TabGroupMoveTarget
): boolean {
  const activeGroupId = getActiveTabGroupId();
  const shown = getLayoutTabGroups().find((g) => g.id === activeGroupId);
  const tab = shown
    ? findLeaf(shown.rootPanel, fromPanelId)?.tabs.find((t) => t.id === tabId)
    : undefined;
  if (!tab) return false;
  const state = useAppStore.getState();
  if (target.kind === "new") {
    state.addTabGroupWithTab(tabId, fromPanelId);
  } else {
    if (target.groupId === activeGroupId) return false;
    if (!getLayoutTabGroups().some((g) => g.id === target.groupId)) return false;
    state.moveTabToGroup(tabId, fromPanelId, target.groupId);
    useAppStore.getState().setActiveTabGroup(target.groupId);
  }
  const group = getLayoutTabGroups().find((g) => g.id === getActiveTabGroupId());
  const leaf = group
    ? getAllLeaves(group.rootPanel).find((l) => l.tabs.some((t) => t.id === tabId))
    : undefined;
  if (!group || !leaf) return false;
  useAppStore.getState().setActiveTab(tabId, leaf.id);
  focusTab(tabId);
  announce(movedToGroupAnnouncement(tab.title, group.name));
  return true;
}

/** The focused panel's active tab, for the palette's move: `null` when there is none. */
export function activeTabMoveSource(): { tabId: string; panelId: string } | null {
  const panelId = getActivePanelId();
  if (!panelId) return null;
  const tabId = findLeaf(getLayoutRenderTree(), panelId)?.activeTabId;
  return tabId ? { tabId, panelId } : null;
}

/** Move the focused panel's active tab into `target` (the palette's picker, #9418). */
export function moveActiveTabToTabGroup(target: TabGroupMoveTarget): boolean {
  const source = activeTabMoveSource();
  return source ? moveTabToTabGroup(source.tabId, source.panelId, target) : false;
}

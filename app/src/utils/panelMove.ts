/**
 * Move tabs between existing panels without dragging (#6750): one tab into a
 * chosen panel, or every tab of a split into its neighbour ("merge"), which
 * drops the emptied split. Closing tab groups merges the same way (#8363):
 * their tabs move into the group that stays, and the emptied groups close.
 * Tabs keep their sessions: `moveTab` re-parents the tab, it never closes it,
 * so nothing is ended and no Reopen toast is needed.
 *
 * Both moves are announced (#10274), in the wording of a tab-group move: the
 * focus lands in the target terminal, which alone does not say a move happened.
 */
import { useAppStore } from "@/store/appStore";
import { getActiveTabGroupId, getLayoutTabGroups } from "@/store/layoutSelectors";
import { findLeaf, getAllLeaves } from "@/utils/panelTree";
import { mergeTargetLeaf } from "@/utils/panelTargets";
import { paneLabel, panePositions } from "@/components/SplitView/paneA11y";
import { announce } from "@/services/announcer";
import type { LeafPanel, PanelNode } from "@/types/terminal";

/** The group tree holding `panelId`, or `null` when no group has it. */
function groupTreeOf(panelId: string): PanelNode | null {
  return getLayoutTabGroups().find((g) => findLeaf(g.rootPanel, panelId))?.rootPanel ?? null;
}

/** The leaf `panelId`, from whichever group holds it. */
function leafOf(panelId: string): LeafPanel | null {
  const root = groupTreeOf(panelId);
  return root ? findLeaf(root, panelId) : null;
}

/**
 * What the live region says after tabs moved into a pane (#10274): the tab's
 * name (or how many moved) and the pane's name from `paneA11y` (#6594), taken
 * after the move, so an emptied source pane that closed is not counted.
 */
export function movedToPaneAnnouncement(what: string, pane: string | null): string {
  return `Moved ${what} to ${pane ? pane.charAt(0).toLowerCase() + pane.slice(1) : "the only pane"}`;
}

/** The current name of pane `panelId` ("Pane 2 of 3"), or `null` when it is alone. */
function paneNameOf(panelId: string): string | null {
  const root = groupTreeOf(panelId);
  const position = root ? panePositions(root).get(panelId) : undefined;
  return position ? paneLabel(position) : null;
}

/** Announce that `tabs` moved into pane `panelId`. */
function announceMovedToPane(tabs: readonly { title: string }[], panelId: string): void {
  const what = tabs.length === 1 ? `“${tabs[0].title}”` : `${tabs.length} tabs`;
  announce(movedToPaneAnnouncement(what, paneNameOf(panelId)));
}

/** Ask the terminal of `tabId` to take focus (a no-op for other tabs). */
function focusTab(tabId: string): void {
  window.dispatchEvent(new CustomEvent("termihub:focus-terminal", { detail: { tabId } }));
}

/**
 * Move `tabId` from `fromPanelId` to the end of `toPanelId` and focus it there.
 * A source panel left empty is removed by `moveTab`. A no-op when either panel
 * is missing or they are the same panel.
 */
export function moveTabToPanel(tabId: string, fromPanelId: string, toPanelId: string): void {
  if (fromPanelId === toPanelId) return;
  const from = leafOf(fromPanelId);
  const tab = from?.tabs.find((t) => t.id === tabId);
  if (!tab || !leafOf(toPanelId)) return;
  useAppStore.getState().moveTab(tabId, fromPanelId, toPanelId, -1);
  focusTab(tabId);
  announceMovedToPane([tab], toPanelId);
}

/** The panel `panelId` would merge into, or `null` when it is alone in its group. */
export function panelMergeTarget(panelId: string): LeafPanel | null {
  const root = groupTreeOf(panelId);
  return root ? mergeTargetLeaf(root, panelId) : null;
}

/**
 * Merge split `panelId` into its neighbour (see {@link panelMergeTarget}):
 * append its tabs, in order, to the neighbour's strip, which removes the
 * emptied panel, and keep the tab that was active in it active. Returns
 * whether it merged; `false` when the panel is alone or missing.
 */
export function mergePanel(panelId: string): boolean {
  const source = leafOf(panelId);
  const target = panelMergeTarget(panelId);
  if (!source || !target) return false;
  const state = useAppStore.getState();
  if (source.tabs.length === 0) {
    state.removePanel(panelId);
    return true;
  }
  for (const tab of source.tabs) state.moveTab(tab.id, panelId, target.id, -1);
  const keep = source.activeTabId ?? source.tabs[source.tabs.length - 1].id;
  state.setActiveTab(keep, target.id);
  focusTab(keep);
  announceMovedToPane(source.tabs, target.id);
  return true;
}

/**
 * Merge tab groups `sourceGroupIds` into `targetGroupId` (#8363, #8382): every
 * tab of theirs, in order, moves into the target's first panel, keeping its
 * session, and the emptied groups close. The target becomes the shown group,
 * and the tab that was active in the shown group (else the last one moved)
 * stays active, as a panel merge keeps its active tab. Returns whether it
 * merged; `false` when the target is missing or among the sources.
 */
export function mergeTabGroups(sourceGroupIds: readonly string[], targetGroupId: string): boolean {
  const groups = getLayoutTabGroups();
  if (sourceGroupIds.includes(targetGroupId)) return false;
  if (!groups.some((g) => g.id === targetGroupId)) return false;
  const sources = sourceGroupIds.filter((id) => groups.some((g) => g.id === id));
  const state = useAppStore.getState();
  // The tab to keep active: the shown group's own, when it is a source.
  const shown = groups.find((g) => g.id === getActiveTabGroupId());
  const shownPanel = shown && sources.includes(shown.id) ? findActiveLeaf(shown) : null;
  let keep = shownPanel?.activeTabId ?? null;
  // Show the target first: a cross-group move takes tabs out of hidden groups only.
  state.setActiveTabGroup(targetGroupId);
  for (const sourceId of sources) {
    const source = getLayoutTabGroups().find((g) => g.id === sourceId);
    if (!source) continue;
    for (const leaf of getAllLeaves(source.rootPanel)) {
      for (const tab of leaf.tabs) {
        useAppStore
          .getState()
          .moveTabToGroupPanel(tab.id, sourceId, leaf.id, targetGroupId, null, "center");
        if (!shownPanel) keep = tab.id;
      }
    }
    useAppStore.getState().closeTabGroup(sourceId);
  }
  if (keep) {
    const target = getLayoutTabGroups().find((g) => g.id === targetGroupId);
    const leaf = target
      ? getAllLeaves(target.rootPanel).find((l) => l.tabs.some((t) => t.id === keep))
      : undefined;
    if (leaf) {
      useAppStore.getState().setActiveTab(keep, leaf.id);
      focusTab(keep);
    }
  }
  return true;
}

/** The focused leaf of `group`, else its first. */
function findActiveLeaf(group: { rootPanel: PanelNode; activePanelId?: string | null }) {
  const leaves = getAllLeaves(group.rootPanel);
  return leaves.find((l) => l.id === group.activePanelId) ?? leaves[0] ?? null;
}

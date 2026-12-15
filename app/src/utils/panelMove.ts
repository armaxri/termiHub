/**
 * Move tabs between existing panels without dragging (#6750): one tab into a
 * chosen panel, or every tab of a split into its neighbour ("merge"), which
 * drops the emptied split. Tabs keep their sessions: `moveTab` re-parents the
 * tab, it never closes it, so nothing is ended and no Reopen toast is needed.
 */
import { useAppStore } from "@/store/appStore";
import { getLayoutTabGroups } from "@/store/layoutSelectors";
import { findLeaf } from "@/utils/panelTree";
import { mergeTargetLeaf } from "@/utils/panelTargets";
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
  if (!from?.tabs.some((t) => t.id === tabId) || !leafOf(toPanelId)) return;
  useAppStore.getState().moveTab(tabId, fromPanelId, toPanelId, -1);
  focusTab(tabId);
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
  return true;
}

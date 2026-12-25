import { useAppStore } from "./appStoreHandle";
import { getComposedLayout } from "./layoutHelpers";
import { findLeafByTab } from "@/utils/panelTree";

/**
 * Bring `tabId` to the front: switch to its tab group when needed and focus it
 * in its panel (#5960). Returns false when the tab is gone. Shared by the
 * agent sidebar's session rows and the partial-restore summary's "Show tab"
 * (#8555).
 */
export function focusTabAnywhere(tabId: string): boolean {
  const state = useAppStore.getState();
  const layout = getComposedLayout(state);
  const active = findLeafByTab(layout.rootPanel, tabId);
  if (active) {
    state.setActiveTab(tabId, active.id);
    return true;
  }
  for (const group of layout.tabGroups) {
    const leaf = findLeafByTab(group.rootPanel, tabId);
    if (!leaf) continue;
    state.setActiveTabGroup(group.id);
    useAppStore.getState().setActiveTab(tabId, leaf.id);
    return true;
  }
  return false;
}

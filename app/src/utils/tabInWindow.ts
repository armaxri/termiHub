import { useAppStore } from "@/store/appStore";
import { collectWindowTabs } from "@/store/layoutHelpers";

/**
 * Whether `tabId` is still a tab of this window, in any panel of any tab group.
 *
 * An editor that unmounts reads this to tell a re-mount (the tab was split,
 * moved or maximized and stays open, #9227) from a close or a move to another
 * window (the tab is gone). The store drops a closed tab before React unmounts
 * its editor, so the answer is already final when the editor's cleanup runs.
 */
export function isTabInWindow(tabId: string): boolean {
  return collectWindowTabs(useAppStore.getState()).some((tab) => tab.id === tabId);
}

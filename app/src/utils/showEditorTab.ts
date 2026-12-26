/**
 * Show an editor tab from a close dialog (#9231).
 *
 * A close dialog's Save can fail for a reason only the editor can resolve: it
 * is not mounted, its save says why in a banner, or it stopped to ask (a
 * conflict, a sudo password). The dialog row then offers "Show editor", which
 * closes the dialog and comes here: the tab's group and panel come to the front
 * and the focus moves into the editor, onto the notice that says why when one
 * is up, else its text.
 */
import { useAppStore } from "@/store/appStore";
import { getLayoutTabGroups } from "@/store/layoutSelectors";
import { getAllLeaves } from "@/utils/panelTree";
import { clock } from "@/utils/clock";
import { sessionTabId, sessionTabPanelId } from "@/components/SplitView/paneA11y";

/** The place of tab `tabId` in this window, or `null` when it is not here. */
export function locateTab(tabId: string): { groupId: string; panelId: string } | null {
  for (const group of getLayoutTabGroups()) {
    for (const leaf of getAllLeaves(group.rootPanel)) {
      if (leaf.tabs.some((tab) => tab.id === tabId)) {
        return { groupId: group.id, panelId: leaf.id };
      }
    }
  }
  return null;
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Focus the first candidate that takes it; a hidden one refuses silently. */
function focusFirst(candidates: ReadonlyArray<Element | null | undefined>): void {
  for (const el of candidates) {
    if (!(el instanceof HTMLElement)) continue;
    el.focus();
    if (document.activeElement === el) return;
  }
}

/** Move the focus into the editor of tab `tabId`: its notice, its text, or the tab. */
function focusEditor(tabId: string): void {
  const panel = document.getElementById(sessionTabPanelId(tabId));
  focusFirst([
    panel?.querySelector(`.ui-pane-notice :is(${FOCUSABLE})`),
    panel?.querySelector(".monaco-editor textarea"),
    panel?.querySelector(FOCUSABLE),
    document.getElementById(sessionTabId(tabId)),
  ]);
}

/**
 * Bring editor tab `tabId` to the front, in whichever group and panel holds
 * it, and focus it once the closing dialog has handed the focus back. Returns
 * whether the tab is in this window.
 */
export function showEditorTab(tabId: string): boolean {
  const located = locateTab(tabId);
  if (!located) return false;
  const { setActiveTabGroup, setActiveTab } = useAppStore.getState();
  setActiveTabGroup(located.groupId);
  setActiveTab(tabId, located.panelId);
  clock.setTimeout(() => focusEditor(tabId));
  return true;
}

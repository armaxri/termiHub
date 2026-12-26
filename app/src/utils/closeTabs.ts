/**
 * Close others / Close tabs to the right (#6161) and Close all (#7060):
 * several tabs of one panel at once, through the same bulk-close guard as a panel or tab group close
 * (#5189): unsaved editors always ask, live sessions ask as the user chose.
 * Each closed tab joins the Reopen toast and can be reopened later.
 */
import { useAppStore } from "@/store/appStore";
import { assessBulkClose, closeAfterProbe } from "@/utils/tabGroupCloseGuard";
import { openTabIds } from "@/store/layoutSelectors";
import { reopenPayloadForTab, showReopenToast } from "@/utils/reopenTab";
import { isPinned } from "@/utils/pinnedTabs";
import type { LeafPanel, TerminalTab } from "@/types/terminal";

/** Which bulk close: the others, the ones right of a tab, or every tab. */
export type BulkCloseKind = "others" | "right" | "all";

/**
 * Which tabs of `panel` a close of the others / the ones right of `tabId` /
 * all of them takes. Pinned tabs (#7060) are never taken: only "Close tab", a
 * middle-click and the close shortcut close a pinned tab.
 */
export function tabsToClose(
  panel: Pick<LeafPanel, "tabs">,
  tabId: string,
  which: BulkCloseKind
): TerminalTab[] {
  const index = panel.tabs.findIndex((t) => t.id === tabId);
  if (index < 0) return [];
  const taken =
    which === "others"
      ? panel.tabs.filter((t) => t.id !== tabId)
      : which === "right"
        ? panel.tabs.slice(index + 1)
        : panel.tabs;
  return taken.filter((t) => !isPinned(t));
}

/** Close `tabs` of `panelId` now, each with its Reopen. */
export function closeTabsNow(panelId: string, tabs: readonly TerminalTab[]): void {
  const { closeTab } = useAppStore.getState();
  for (const tab of tabs) {
    closeTab(tab.id, panelId);
    showReopenToast(reopenPayloadForTab(tab));
  }
}

/** Close `tabs` of `panelId`, first confirming when a session would end or edits be lost. */
export function closeTabsGuarded(panelId: string, tabs: readonly TerminalTab[]): void {
  if (tabs.length === 0) return;
  closeAfterProbe(tabs, "pointer", (probed, waited) => {
    // Tabs closed while the local foreground probe ran (#6804) are left out.
    const open = waited ? openTabIds() : null;
    const left = open ? tabs.filter((t) => open.has(t.id)) : tabs;
    if (left.length === 0) return;
    const { liveCount, runningCount, dirtyCount, automationCount, prompt, rows } = assessBulkClose(
      [...left],
      "pointer",
      probed
    );
    if (!prompt) {
      closeTabsNow(panelId, left);
      return;
    }
    useAppStore.getState().setPendingSessionCloseConfirm({
      kind: "tabs",
      panelId,
      tabIds: left.map((t) => t.id),
      liveCount,
      runningCount,
      dirtyCount,
      ...(automationCount > 0 ? { automationCount } : {}),
      rows,
      tabCount: left.length,
    });
  });
}

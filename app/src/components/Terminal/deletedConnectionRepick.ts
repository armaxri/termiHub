/**
 * What follows a pick in a deleted connection's placeholder (#9001): the swap
 * only fixes the open tab, so the confirmation offers what is still left, the
 * other placeholders of the same deleted connection and the saved workspace,
 * which keeps the gone reference until it is updated.
 */

import { getComposedLayout, useAppStore } from "@/store/appStore";
import { deletedConnectionTabIds, layoutPanels } from "@/store/deletedConnectionTabs";
import { toast, type ToastOptions } from "@/components/ui";
import { requestActiveWorkspaceUpdate } from "@/components/WorkspaceSidebar/WorkspaceUpdateHost";
import { getAllLeaves } from "@/utils/panelTree";
import { quoteName } from "@/utils/joinWords";
import { tf } from "@/i18n/catalog";
import type { WorkspaceTabDef } from "@/types/workspace";

type ToastAction = NonNullable<ToastOptions["action"]>;

/** The open placeholder tabs of the deleted connection `connectionRef`. */
export function openDeletedConnectionTabIds(connectionRef: string): string[] {
  return deletedConnectionTabIds(
    layoutPanels(getComposedLayout(useAppStore.getState())),
    connectionRef
  );
}

/** The title of the open tab `tabId`, or `undefined`. */
function openTabTitle(tabId: string): string | undefined {
  const panels = layoutPanels(getComposedLayout(useAppStore.getState()));
  for (const panel of panels) {
    for (const leaf of getAllLeaves(panel)) {
      const tab = leaf.tabs.find((t) => t.id === tabId);
      if (tab) return tab.title;
    }
  }
  return undefined;
}

/** What a pick replaced, for {@link pickInDeletedConnectionTab}. */
export interface RepickRequest {
  /** The placeholder the user picked in. */
  tabId: string;
  /** The deleted connection it stands for. */
  connectionRef: string;
  picked: WorkspaceTabDef;
  /** The active workspace's name, or `null` while none is active. */
  workspaceName: string | null;
}

/** The workspace's Update, as the status-bar menu labels it. */
function updateAction(workspaceName: string): ToastAction {
  return {
    label: `Update ${quoteName(workspaceName)}`,
    onClick: requestActiveWorkspaceUpdate,
    testId: "deleted-connection-repick-update",
  };
}

/** Say what was opened in `count` tabs, offering `action`. */
function confirmRepick(
  tabId: string,
  count: number,
  workspaceName: string | null,
  action: ToastAction
): void {
  const name = quoteName(openTabTitle(tabId) ?? "the connection");
  const message =
    count > 1
      ? tf("workspace.deletedTab.openedMany", { name, count })
      : tf("workspace.deletedTab.opened", { name });
  // toast-policy: no-in-place-surface — the saved workspace on disk still holds the deleted connection
  toast.success(message, {
    id: `deleted-connection-repick-${tabId}`,
    description: workspaceName
      ? tf("workspace.deletedTab.keepsRef", { workspace: quoteName(workspaceName) })
      : undefined,
    action,
    testId: "deleted-connection-repick-toast",
  });
}

/**
 * Replace the placeholder with the picked connection, then confirm it with
 * the one next step that is left: "Use for all N tabs" while other
 * placeholders stand for the same deleted connection, else Update of the
 * active workspace. With neither, the opened tab says it all, so no toast.
 */
export function pickInDeletedConnectionTab({
  tabId,
  connectionRef,
  picked,
  workspaceName,
}: RepickRequest): void {
  const others = openDeletedConnectionTabIds(connectionRef).filter((id) => id !== tabId);
  const { replaceDeletedConnectionTab } = useAppStore.getState();
  replaceDeletedConnectionTab(tabId, picked);

  if (others.length > 0) {
    confirmRepick(tabId, 1, workspaceName, {
      label: tf("workspace.deletedTab.useForAll", { count: others.length + 1 }),
      testId: "deleted-connection-repick-all",
      onClick: () => {
        const remaining = openDeletedConnectionTabIds(connectionRef);
        const replaced =
          remaining.length > 0
            ? useAppStore
                .getState()
                .replaceDeletedConnectionTab(remaining[0], picked, { all: true })
            : [];
        if (workspaceName) {
          confirmRepick(tabId, replaced.length + 1, workspaceName, updateAction(workspaceName));
        }
      },
    });
    return;
  }
  if (workspaceName) confirmRepick(tabId, 1, workspaceName, updateAction(workspaceName));
}

import { useAppStore } from "@/store/appStore";
import { markRowSaved } from "@/store/savedRows";
import { sidebarShown } from "@/store/slices/uiChromeSlice";
import { showSidebarView } from "@/services/sidebarFocus";
import { toast } from "@/components/ui";
import { countOf, joinWordsCapped, quoteName } from "@/utils/joinWords";
import { showUndoToast } from "@/utils/undoableDelete";

/** What a workspace save wrote (#8953), for its confirmation. */
export interface WorkspaceSaveResult {
  /** The saved workspace's id. */
  id: string;
  /** Its name as saved. */
  name: string;
  /** How many tabs the saved workspace holds. */
  tabCount: number;
  /** Titles of the open tabs a workspace cannot hold (Settings, …), left out. */
  skippedTabs: readonly string[];
}

/** Whether the Workspaces list is on screen, so its row mark is visible. */
function workspacesListShown(): boolean {
  const state = useAppStore.getState();
  return state.sidebarView === "workspaces" && sidebarShown(state);
}

/** The line naming the tabs left out of the save, and why. */
export function skippedTabsLine(skippedTabs: readonly string[]): string {
  const names = joinWordsCapped(skippedTabs.map(quoteName));
  return `${names} ${skippedTabs.length === 1 ? "isn't" : "aren't"} saved in workspaces`;
}

/** Options of {@link confirmWorkspaceSaved}. */
export interface WorkspaceSaveConfirmOptions {
  /**
   * The save replaced a workspace's saved layout (Update, #9417): puts the
   * previous definition back. The confirmation then always shows, as the
   * shared Undo toast, even while the Workspaces list is on screen, because
   * the row mark alone does not say that a layout was replaced.
   */
  onUndo?: () => void;
}

/** The "Show" link to the Workspaces list, for a toast raised while it is hidden. */
function showWorkspacesLink() {
  return {
    label: "Show",
    onClick: () => showSidebarView("workspaces"),
    testId: "workspace-saved-toast-show",
  };
}

/**
 * The one confirmation of a workspace save (#8953): Save as new, Overwrite,
 * Update and the editor's Save all end here. The saved row in the Workspaces
 * list gets the shared just-saved mark; when that list is not on screen a
 * success toast says what was saved and offers to show it. Tabs left out of
 * the save are named, so the user never believes the whole layout was kept.
 */
export function confirmWorkspaceSaved(
  result: WorkspaceSaveResult,
  options: WorkspaceSaveConfirmOptions = {}
): void {
  markRowSaved("workspaces", result.id);
  const tabs = countOf(result.tabCount, "tab");
  const description =
    result.skippedTabs.length > 0 ? skippedTabsLine(result.skippedTabs) : undefined;
  if (options.onUndo) {
    showUndoToast(`Updated workspace ${quoteName(result.name)} · ${tabs}`, {
      description,
      testId: "workspace-updated-toast",
      link: workspacesListShown() ? undefined : showWorkspacesLink(),
      onUndo: options.onUndo,
    });
    return;
  }
  const message = `Saved workspace ${quoteName(result.name)} · ${tabs}`;
  const testId = "workspace-saved-toast";
  if (workspacesListShown()) {
    if (!description) return;
    // toast-policy: explains-outcome — the marked row does not say which tabs were left out
    toast.success(message, { description, testId });
    return;
  }
  // toast-policy: off-screen — the saved row is in the Workspaces list, which does not show
  toast.success(message, {
    description,
    testId,
    link: showWorkspacesLink(),
  });
}

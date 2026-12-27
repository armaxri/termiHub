import { LayoutGrid, Plus, Save } from "lucide-react";
import { SidebarEmptyState, type SidebarEmptyAction } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { LockedStoreState } from "@/components/Settings/LockedStoreState";
import { useLockedStores } from "@/hooks/useLockedStores";

/** What the Workspaces area is for (#6580). */
export const WORKSPACES_PURPOSE =
  "Save the tabs and splits you have open and reopen them together in one click.";

/** Props for {@link WorkspacesEmptyState}. */
export interface WorkspacesEmptyStateProps {
  /**
   * Whether a tab a workspace keeps is open, so the current layout can be
   * saved: a Settings tab alone is not (#8953, #9277), the toolbar's rule.
   */
  hasSavableTabs: boolean;
  /** Opens the workspace editor for a new workspace. */
  onNew: () => void;
  /** Opens the "Save current layout" dialog. */
  onSaveCurrent: () => void;
}

/**
 * The Workspaces sidebar with no workspaces (#6580, shared pattern #6579).
 *
 * With tabs open that a workspace keeps, the quickest first step is to save
 * them as they are, so "Save current layout" is the primary button and the
 * editor is the second way. With nothing to save (no tabs, or only tabs a
 * workspace does not keep, such as Settings, #9277): only "New workspace".
 *
 * When a newer termiHub saved the workspaces, it shows the shared locked state
 * instead, with no create offer (#9368).
 */
export function WorkspacesEmptyState({
  hasSavableTabs,
  onNew,
  onSaveCurrent,
}: WorkspacesEmptyStateProps) {
  const locked = useLockedStores().includes("workspaces");
  const newWorkspace: SidebarEmptyAction = {
    label: "New workspace",
    icon: <Plus size={ICON_SIZE.sm} />,
    onClick: onNew,
    testId: "workspace-empty-new-btn",
  };
  const saveCurrent: SidebarEmptyAction = {
    label: "Save current layout",
    icon: <Save size={ICON_SIZE.sm} />,
    onClick: onSaveCurrent,
    testId: "workspace-empty-save-current-btn",
  };
  if (locked) {
    return <LockedStoreState stores={["workspaces"]} data-testid="workspaces-locked" />;
  }
  return (
    <SidebarEmptyState
      icon={LayoutGrid}
      title="No workspaces yet"
      purpose={WORKSPACES_PURPOSE}
      primaryAction={hasSavableTabs ? saveCurrent : newWorkspace}
      secondaryAction={hasSavableTabs ? newWorkspace : undefined}
      data-testid="workspace-empty-message"
    />
  );
}

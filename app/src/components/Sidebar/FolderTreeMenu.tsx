import { ArrowDownAZ, ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { MenuItem, MenuSeparator } from "@/components/ui";
import type { ToolbarMenuEntry } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

/** Props for {@link folderTreeMenuEntries} and {@link FolderTreeMenuItems}. */
export interface FolderTreeMenuItemsProps {
  /** Prefix of the test hooks: `connection-list`, `automation-list`, `agent-<id>`. */
  testIdPrefix: string;
  /** Whether the tree has any folder; without one Collapse all and Expand all are left out. */
  hasFolders: boolean;
  /** Collapses every folder. */
  onCollapseAll: () => void;
  /** Expands every folder. */
  onExpandAll: () => void;
  /**
   * Sorts the top level by name (one-shot, with Undo). Omitted where the list
   * keeps name order itself (an agent's, #7496).
   */
  onSortByName?: () => void;
}

/**
 * The folder tree's tools (#6842, #7907): Collapse all, Expand all and a
 * one-shot sort of the top level, as menu entries. A foldered list hands them
 * to its `SidebarToolbar` (`menuEntries`), which puts them in the toolbar's one
 * "…" menu at the right edge (#8144); an agent shows them in its own "…" menu
 * through {@link FolderTreeMenuItems} (#7986). Alt+click on a folder does the
 * same for one subtree.
 */
export function folderTreeMenuEntries({
  testIdPrefix,
  hasFolders,
  onCollapseAll,
  onExpandAll,
  onSortByName,
}: FolderTreeMenuItemsProps): ToolbarMenuEntry[] {
  // Without a folder the two rows have nothing to act on, so the menu leaves
  // them out rather than showing them greyed with no reason (#9894).
  const entries: ToolbarMenuEntry[] = hasFolders
    ? [
        {
          id: "collapse-all",
          label: "Collapse all folders",
          icon: <ChevronsDownUp size={ICON_SIZE.sm} />,
          onSelect: onCollapseAll,
          testId: `${testIdPrefix}-collapse-all`,
        },
        {
          id: "expand-all",
          label: "Expand all folders",
          icon: <ChevronsUpDown size={ICON_SIZE.sm} />,
          onSelect: onExpandAll,
          testId: `${testIdPrefix}-expand-all`,
        },
      ]
    : [];
  if (onSortByName) {
    // The separator only parts Sort from the folder rows; alone it would dangle.
    if (entries.length > 0) entries.push({ type: "separator", id: "sort-sep" });
    entries.push({
      id: "sort-by-name",
      label: "Sort by name",
      icon: <ArrowDownAZ size={ICON_SIZE.sm} />,
      onSelect: onSortByName,
      testId: `${testIdPrefix}-sort-by-name`,
    });
  }
  return entries;
}

/** {@link folderTreeMenuEntries} rendered as items of an open menu (an agent's "…"). */
export function FolderTreeMenuItems(props: FolderTreeMenuItemsProps) {
  return (
    <>
      {folderTreeMenuEntries(props).map((entry) => {
        if (entry.type === "separator") return <MenuSeparator key={entry.id} />;
        if (entry.type === "label" || entry.type === "submenu") return null;
        return (
          <MenuItem
            key={entry.id}
            icon={entry.icon}
            disabled={entry.disabled}
            onSelect={entry.onSelect}
            data-testid={entry.testId}
          >
            {entry.label}
          </MenuItem>
        );
      })}
    </>
  );
}

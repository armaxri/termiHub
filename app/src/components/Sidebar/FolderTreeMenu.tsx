import { ArrowDownAZ, ChevronsDownUp, ChevronsUpDown, MoreHorizontal } from "lucide-react";
import {
  Button,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItem,
  MenuSeparator,
  Tooltip,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

/** Props for {@link FolderTreeMenuItems}. */
export interface FolderTreeMenuItemsProps {
  /** Prefix of the test hooks: `connection-list`, `automation-list`, `agent-<id>`. */
  testIdPrefix: string;
  /** Whether the tree has any folder; without one the folder items are disabled. */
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
 * one-shot sort of the top level. {@link FolderTreeMenu} shows them in a
 * list's toolbar; an agent shows them in its own "…" menu (#7986).
 */
export function FolderTreeMenuItems({
  testIdPrefix,
  hasFolders,
  onCollapseAll,
  onExpandAll,
  onSortByName,
}: FolderTreeMenuItemsProps) {
  return (
    <>
      <MenuItem
        icon={<ChevronsDownUp size={ICON_SIZE.sm} />}
        disabled={!hasFolders}
        onSelect={onCollapseAll}
        data-testid={`${testIdPrefix}-collapse-all`}
      >
        Collapse all folders
      </MenuItem>
      <MenuItem
        icon={<ChevronsUpDown size={ICON_SIZE.sm} />}
        disabled={!hasFolders}
        onSelect={onExpandAll}
        data-testid={`${testIdPrefix}-expand-all`}
      >
        Expand all folders
      </MenuItem>
      {onSortByName && (
        <>
          <MenuSeparator />
          <MenuItem
            icon={<ArrowDownAZ size={ICON_SIZE.sm} />}
            onSelect={onSortByName}
            data-testid={`${testIdPrefix}-sort-by-name`}
          >
            Sort by name
          </MenuItem>
        </>
      )}
    </>
  );
}

/** Props for {@link FolderTreeMenu}. */
export type FolderTreeMenuProps = FolderTreeMenuItemsProps;

/**
 * A foldered list's toolbar overflow menu (#6842, #7907: Connections and
 * Automations): the tools a large tree needs to get back to an overview —
 * Collapse all, Expand all — and a one-shot sort of the top level. Alt+click
 * on a folder does the same for one subtree.
 */
export function FolderTreeMenu(props: FolderTreeMenuProps) {
  const { testIdPrefix } = props;
  return (
    <DropdownMenuRoot>
      <Tooltip content="More tree actions" side="top">
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            icon={<MoreHorizontal size={ICON_SIZE.sm} />}
            aria-label="More tree actions"
            data-testid={`${testIdPrefix}-tree-menu`}
          />
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        sideOffset={4}
        data-testid={`${testIdPrefix}-tree-menu-content`}
      >
        <FolderTreeMenuItems {...props} />
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

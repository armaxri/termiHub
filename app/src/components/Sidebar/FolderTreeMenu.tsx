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

/** Props for {@link FolderTreeMenu}. */
export interface FolderTreeMenuProps {
  /** Prefix of the test hooks: `connection-list`, `automation-list`. */
  testIdPrefix: string;
  /** Whether the tree has any folder; without one the folder items are disabled. */
  hasFolders: boolean;
  /** Collapses every folder. */
  onCollapseAll: () => void;
  /** Expands every folder. */
  onExpandAll: () => void;
  /** Sorts the top level by name (one-shot, with Undo). */
  onSortByName: () => void;
}

/**
 * A foldered list's toolbar overflow menu (#6842, #7907: Connections and
 * Automations): the tools a large tree needs to get back to an overview —
 * Collapse all, Expand all — and a one-shot sort of the top level. Alt+click
 * on a folder does the same for one subtree.
 */
export function FolderTreeMenu({
  testIdPrefix,
  hasFolders,
  onCollapseAll,
  onExpandAll,
  onSortByName,
}: FolderTreeMenuProps) {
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
        <MenuSeparator />
        <MenuItem
          icon={<ArrowDownAZ size={ICON_SIZE.sm} />}
          onSelect={onSortByName}
          data-testid={`${testIdPrefix}-sort-by-name`}
        >
          Sort by name
        </MenuItem>
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

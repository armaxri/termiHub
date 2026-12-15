import { Eye, EyeOff } from "lucide-react";
import { Button, SearchInput, Tooltip } from "@/components/ui";
import { SortHeader } from "@/components/Sidebar/FileSortHeader";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { FileListColumns } from "@/hooks/useFileListView";
import type { PaneSide } from "@/services/paneTransfer";
import type { FileSortKey, SortDirection } from "@/utils/fileBrowserNav";

/** Props for {@link PaneListHeader}. */
export interface PaneListHeaderProps {
  side: PaneSide;
  /** Pane heading, for the controls' accessible names. */
  title: string;
  filterQuery: string;
  onFilterChange: (query: string) => void;
  showHidden: boolean;
  onToggleHidden: () => void;
  sort: { key: FileSortKey; dir: SortDirection };
  onSort: (key: FileSortKey) => void;
  columns: FileListColumns;
}

/**
 * The bar above a transfer-view pane's rows (#6643): the sidebar file list's
 * filter box and sort headers (Name / Modified / Size), plus the pane's own
 * hidden-files toggle.
 */
export function PaneListHeader({
  side,
  title,
  filterQuery,
  onFilterChange,
  showHidden,
  onToggleHidden,
  sort,
  onSort,
  columns,
}: PaneListHeaderProps) {
  const prefix = `transfer-pane-${side}`;
  const header = (col: FileSortKey, label: string) => (
    <SortHeader
      label={label}
      col={col}
      activeKey={sort.key}
      direction={sort.dir}
      onToggle={onSort}
      block="transfer-pane"
      testIdPrefix={prefix}
    />
  );
  return (
    <div className="transfer-pane__subbar">
      <div className="transfer-pane__filter-row">
        <SearchInput
          size="sm"
          value={filterQuery}
          onValueChange={onFilterChange}
          placeholder="Filter"
          aria-label={`${title}: filter files`}
          data-testid={`${prefix}-filter`}
          clearLabel="Clear filter"
          clearTestId={`${prefix}-filter-clear`}
        />
        <Tooltip content={showHidden ? "Hide hidden files" : "Show hidden files"} side="top">
          <Button
            variant="ghost"
            size="sm"
            icon={showHidden ? <Eye size={ICON_SIZE.sm} /> : <EyeOff size={ICON_SIZE.sm} />}
            aria-label={`${title}: show hidden files`}
            aria-pressed={showHidden}
            onClick={onToggleHidden}
            data-testid={`${prefix}-toggle-hidden`}
          />
        </Tooltip>
      </div>
      <div className="transfer-pane__columns">
        {header("name", "Name")}
        {columns.modified && header("modified", "Modified")}
        {columns.size && header("size", "Size")}
      </div>
    </div>
  );
}

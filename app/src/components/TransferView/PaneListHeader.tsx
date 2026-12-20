import { SearchInput } from "@/components/ui";
import { SortHeader } from "@/components/Sidebar/FileSortHeader";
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
  sort: { key: FileSortKey; dir: SortDirection };
  onSort: (key: FileSortKey) => void;
  columns: FileListColumns;
}

/**
 * The bar above a transfer-view pane's rows (#6643): the sidebar file list's
 * filter box and sort headers (Name / Modified / Size). "Show hidden files"
 * sits in the pane's "…" menu, as in the sidebar (#8315).
 */
export function PaneListHeader({
  side,
  title,
  filterQuery,
  onFilterChange,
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
      testIdPrefix={prefix}
    />
  );
  return (
    <div className="file-browser__subbar">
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
      <div className="file-browser__columns">
        {header("name", "Name")}
        {columns.modified && header("modified", "Modified")}
        {columns.size && header("size", "Size")}
      </div>
    </div>
  );
}

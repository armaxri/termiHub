import { SidebarSearch } from "@/components/ui";
import { SortHeader } from "@/components/Sidebar/FileSortHeader";
import type { FileListColumns } from "@/hooks/useFileListView";
import type { PaneSide } from "@/services/paneTransfer";
import type { FileSortKey, SortDirection } from "@/utils/fileBrowserNav";

/** Props for {@link PaneSearch}. */
export interface PaneSearchProps {
  side: PaneSide;
  filterQuery: string;
  onFilterChange: (query: string) => void;
  /** Enter in the search opens the top row, as a double-click would (#8576). */
  onActivateTopHit: () => void;
  /** The folder lists rows (hidden files already left out): the search shows. */
  hasItems: boolean;
  /** The search hides every row: its one no-results block shows under it. */
  nothingMatches: boolean;
}

/**
 * A transfer-view pane's search (#6643): the one sidebar search (#8572), as in
 * the File browser. A search that hides every row shows the shared no-results
 * block under the field. It is foldable (#9061): where the panes stack, it is
 * a search icon at the end of the path and action line until it is used, so
 * each pane keeps a row more for its files (TransferView.css).
 */
export function PaneSearch({
  side,
  filterQuery,
  onFilterChange,
  onActivateTopHit,
  hasItems,
  nothingMatches,
}: PaneSearchProps) {
  const prefix = `transfer-pane-${side}`;
  return (
    <SidebarSearch
      things="files"
      value={filterQuery}
      onValueChange={onFilterChange}
      onActivateTopHit={onActivateTopHit}
      hasItems={hasItems}
      nothingMatches={nothingMatches}
      foldable
      data-testid={`${prefix}-filter`}
      clearTestId={`${prefix}-filter-clear`}
      toggleTestId={`${prefix}-filter-toggle`}
      noResultsTestId={`${prefix}-no-results`}
      noResultsClearTestId={`${prefix}-no-results-clear`}
    />
  );
}

/** Props for {@link PaneListHeader}. */
export interface PaneListHeaderProps {
  side: PaneSide;
  /** The search hides every row: the sort headers give way to its no-results block. */
  nothingMatches: boolean;
  sort: { key: FileSortKey; dir: SortDirection };
  onSort: (key: FileSortKey) => void;
  columns: FileListColumns;
}

/**
 * The sort headers above a transfer-view pane's rows (#6643): Name / Modified /
 * Size, under the pane's search ({@link PaneSearch}). They give way to the
 * search's no-results block. "Show hidden files" sits in the pane's "…" menu,
 * as in the sidebar (#8315).
 */
export function PaneListHeader({
  side,
  nothingMatches,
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
  if (nothingMatches) return null;
  return (
    <div className="file-browser__subbar">
      <div className="file-browser__columns">
        {header("name", "Name")}
        {columns.modified && header("modified", "Modified")}
        {columns.size && header("size", "Size")}
      </div>
    </div>
  );
}

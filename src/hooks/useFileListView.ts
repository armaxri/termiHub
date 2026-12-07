import { useMemo } from "react";
import type { FileEntry } from "@/types/connection";
import { formatBytes } from "@/utils/formatters";
import {
  filterEntries,
  filterHiddenEntries,
  sortEntries,
  type FileSortKey,
  type SortDirection,
} from "@/utils/fileBrowserNav";

/** Which of the Modified / Size columns the current listing shows (#5623). */
export interface FileListColumns {
  modified: boolean;
  size: boolean;
}

/**
 * Show a data column only when at least one listed entry has a value for it, so
 * a header never promises a column of blanks (#5623).
 */
export function fileListColumns(entries: readonly FileEntry[]): FileListColumns {
  return {
    modified: entries.some((e) => !!e.modified),
    size: entries.some((e) => !e.isDirectory && formatBytes(e.size) !== ""),
  };
}

/** What a file list shows of a directory listing (see {@link useFileListView}). */
export interface FileListViewOptions {
  showHidden: boolean;
  sort: { key: FileSortKey; dir: SortDirection };
  filterQuery: string;
}

/** The rows a file list renders, and the data columns it shows. */
export interface FileListView {
  /** The listing without hidden entries (unless shown), unsorted. */
  visibleEntries: FileEntry[];
  /** The rows to render, in order: hidden filter, then sort, then text filter. */
  displayEntries: FileEntry[];
  /** Columns follow the unfiltered listing, so they do not jump while filtering. */
  columns: FileListColumns;
}

/**
 * The display pipeline shared by the sidebar file browser and the transfer
 * view's panes (#6643): hidden filter first, then sort, then the text filter.
 * The result is the single source of order for both the rendered rows and the
 * keyboard navigation. Separate memos keep filter keystrokes from re-sorting
 * the whole directory and the hidden toggle from re-running the text filter.
 */
export function useFileListView(
  entries: FileEntry[],
  { showHidden, sort, filterQuery }: FileListViewOptions
): FileListView {
  const visibleEntries = useMemo(
    () => filterHiddenEntries(entries, showHidden),
    [entries, showHidden]
  );
  const sortedEntries = useMemo(
    () => sortEntries(visibleEntries, sort.key, sort.dir),
    [visibleEntries, sort.key, sort.dir]
  );
  const displayEntries = useMemo(
    () => filterEntries(sortedEntries, filterQuery),
    [sortedEntries, filterQuery]
  );
  const columns = useMemo(() => fileListColumns(visibleEntries), [visibleEntries]);
  return { visibleEntries, displayEntries, columns };
}

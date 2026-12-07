import { ChevronDown, ChevronUp } from "lucide-react";
import type { FileSortKey, SortDirection } from "@/utils/fileBrowserNav";
import { ICON_SIZE } from "@/components/ui/iconSize";

/**
 * Sortable column headers of a file list, shared by the sidebar file browser
 * and the transfer view's panes (#6643). `block` is the BEM block the classes
 * hang off (`file-browser__col…` / `transfer-pane__col…`), so each list keeps
 * its own column widths; `testIdPrefix` prefixes the `-sort-<col>` test ids.
 */

/** Props for {@link SortHeader}. */
export interface SortHeaderProps {
  label: string;
  col: FileSortKey;
  activeKey: FileSortKey;
  direction: SortDirection;
  onToggle: (col: FileSortKey) => void;
  /** BEM block of the classes. Defaults to the sidebar's `file-browser`. */
  block?: string;
  /** Prefix of the `<prefix>-sort-<col>` test id. Defaults to `file-browser`. */
  testIdPrefix?: string;
  /** Extra content after the label (the Name header's "sorted by" hint, #5671). */
  children?: React.ReactNode;
}

/** A single clickable sort-column header. Toggles direction when re-clicked. */
export function SortHeader({
  label,
  col,
  activeKey,
  direction,
  onToggle,
  block = "file-browser",
  testIdPrefix = "file-browser",
  children,
}: SortHeaderProps) {
  const active = activeKey === col;
  // `aria-sort` is only valid on columnheader/rowheader, and these headers are
  // plain buttons outside any grid — so the sort state goes in the name (#4349).
  const accessibleLabel = active
    ? `${label}, sorted ${direction === "asc" ? "ascending" : "descending"}`
    : `Sort by ${label}`;
  return (
    <button
      type="button"
      className={`ui-section-label ${block}__col ${block}__col--${col}${
        active ? ` ${block}__col--active` : ""
      }`}
      onClick={() => onToggle(col)}
      aria-label={accessibleLabel}
      data-testid={`${testIdPrefix}-sort-${col}`}
    >
      <span>{label}</span>
      {children}
      {active &&
        (direction === "asc" ? (
          <ChevronUp size={ICON_SIZE.xs} className={`${block}__col-caret`} />
        ) : (
          <ChevronDown size={ICON_SIZE.xs} className={`${block}__col-caret`} />
        ))}
    </button>
  );
}

/**
 * "· sorted by size ↓" beside the Name header (#5671): the active sort column
 * is not always on screen — Modified / Size hide with their headers at narrow
 * widths (CSS container queries) or when the listing has no such data. The
 * hint is visible exactly then: `always` when the column is not rendered at
 * all, otherwise only inside the container query that hides that column.
 */
export function SortedByHint({
  sortKey,
  direction,
  always,
}: {
  sortKey: Exclude<FileSortKey, "name">;
  direction: SortDirection;
  always: boolean;
}) {
  return (
    <span
      className={`file-browser__col-sorted-by file-browser__col-sorted-by--${sortKey}${
        always ? " file-browser__col-sorted-by--always" : ""
      }`}
      data-testid="file-browser-sorted-by"
    >
      · sorted by {sortKey}
      {direction === "asc" ? (
        <ChevronUp size={ICON_SIZE.xs} className="file-browser__col-caret" aria-label="ascending" />
      ) : (
        <ChevronDown
          size={ICON_SIZE.xs}
          className="file-browser__col-caret"
          aria-label="descending"
        />
      )}
    </span>
  );
}

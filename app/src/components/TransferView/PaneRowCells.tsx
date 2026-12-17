import { File, Folder } from "lucide-react";
import { CutName } from "@/components/ui/TruncatedText";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { FileListColumns } from "@/hooks/useFileListView";
import type { FileEntry } from "@/types/connection";
import { isHiddenEntry } from "@/utils/fileBrowserNav";
import { formatAbsoluteTime, formatBytes, formatCompactAge } from "@/utils/formatters";

/** The leading folder / file glyph of a transfer-pane row and its rename field. */
export function PaneEntryIcon({ entry }: { entry: FileEntry }) {
  return entry.isDirectory ? (
    <Folder size={ICON_SIZE.sm} className="transfer-pane__icon" aria-hidden="true" />
  ) : (
    <File size={ICON_SIZE.sm} className="transfer-pane__icon" aria-hidden="true" />
  );
}

/**
 * The cells of a transfer-view pane's row (#3558; #6643): icon, name,
 * Modified and Size, aligned under the pane's column headers. The row itself
 * is the one file list's (#7911).
 */
export function PaneRowCells({ entry, columns }: { entry: FileEntry; columns: FileListColumns }) {
  return (
    <>
      <PaneEntryIcon entry={entry} />
      <span
        className={
          // Hidden (dot) entries are shown by default but dimmed (#7145).
          isHiddenEntry(entry)
            ? "transfer-pane__name transfer-pane__name--hidden"
            : "transfer-pane__name"
        }
      >
        <CutName text={entry.name} tooltip />
      </span>
      {columns.modified && (
        <span
          className="transfer-pane__cell transfer-pane__modified"
          title={formatAbsoluteTime(entry.modified) || undefined}
        >
          {formatCompactAge(entry.modified)}
        </span>
      )}
      {columns.size && (
        <span className="transfer-pane__cell transfer-pane__size">
          {entry.isDirectory ? "" : formatBytes(entry.size)}
        </span>
      )}
    </>
  );
}

import { useState } from "react";
import { File, FileSymlink, FileWarning, Folder, FolderSymlink } from "lucide-react";
import { Tooltip } from "@/components/ui/Tooltip";
import { CutName } from "@/components/ui/TruncatedText";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { FileListColumns } from "@/hooks/useFileListView";
import { t } from "@/i18n/catalog";
import type { FileEntry } from "@/types/connection";
import { isHiddenEntry } from "@/utils/fileBrowserNav";
import { formatAbsoluteTime, formatBytes, formatCompactAge } from "@/utils/formatters";
import { findMatchRange } from "@/utils/searchHighlight";
import { isUndecodableEntry, undecodableNameExplanation } from "@/utils/undecodableName";
import { FileRowSymlinkTarget } from "./FileRowSymlinkTarget";
import "./FileBrowser.css";

/**
 * Screen-reader name for a file row: the entry name plus its type, which the
 * glyph alone conveys only visually (#4349).
 */
export function fileRowAccessibleName(entry: FileEntry): string {
  const name = baseRowAccessibleName(entry);
  return isUndecodableEntry(entry) ? `${name}, ${t("files.undecodableName.badge")}` : name;
}

/** {@link fileRowAccessibleName} without the undecodable-name note. */
function baseRowAccessibleName(entry: FileEntry): string {
  if (entry.isSymlink) {
    const kind = entry.isDirectory ? "symbolic link to a folder" : "symbolic link";
    return entry.symlinkTarget
      ? `${entry.name}, ${kind}, target ${entry.symlinkTarget}`
      : `${entry.name}, ${kind}`;
  }
  return `${entry.name}, ${entry.isDirectory ? "folder" : "file"}`;
}

/**
 * The leading folder / file glyph of a file row, its rename field and a new
 * entry's name field, in the sidebar file browser and the transfer view's
 * panes alike (#8315, #8803).
 */
export function FileEntryIcon({ entry }: { entry: Pick<FileEntry, "isDirectory" | "isSymlink"> }) {
  // Symbolic links get a distinct badge-arrow glyph so they read differently
  // from a plain file/folder; a symlink-to-directory keeps the folder variant.
  if (entry.isSymlink) {
    return entry.isDirectory ? (
      <FolderSymlink
        size={ICON_SIZE.md}
        className="file-browser__icon file-browser__icon--folder file-browser__icon--symlink"
      />
    ) : (
      <FileSymlink size={ICON_SIZE.md} className="file-browser__icon file-browser__icon--symlink" />
    );
  }
  return entry.isDirectory ? (
    <Folder size={ICON_SIZE.md} className="file-browser__icon file-browser__icon--folder" />
  ) : (
    <File size={ICON_SIZE.md} className="file-browser__icon" />
  );
}

/**
 * The cells of one file row: glyph, name (with a symlink's "→ target" hint and
 * an undecodable name's warning), Modified and Size, aligned under the list's
 * column headers. The one row look of a file listing (#8315): the sidebar file
 * browser and both transfer-view panes draw their rows through this. While the
 * list is searched, the part of the name the search matched is highlighted
 * the way every sidebar list marks it (#8603).
 */
export function FileRowCells({
  entry,
  columns,
  query = "",
}: {
  entry: FileEntry;
  columns: FileListColumns;
  /** The list's search; its match in the name is highlighted (#8603). */
  query?: string;
}) {
  const undecodable = isUndecodableEntry(entry);
  const nameMatch = findMatchRange(entry.name, query);
  // Files show a real byte size; directories show none. `formatBytes` returns an
  // empty string when the size is missing/invalid, so a file whose backend never
  // populated `size` gets a blank cell instead of the old "NaN GB" (#2798).
  const sizeLabel = entry.isDirectory ? "" : formatBytes(entry.size);
  return (
    <>
      <FileEntryIcon entry={entry} />
      <span className="file-browser__body">
        <span className="file-browser__name-line">
          <span
            className={[
              "file-browser__name",
              entry.isSymlink && entry.symlinkTarget && "file-browser__name--link",
              // Hidden (dot) entries are shown by default but dimmed (#7145).
              isHiddenEntry(entry) && "file-browser__name--hidden",
              undecodable && "file-browser__name--undecodable",
            ]
              .filter(Boolean)
              .join(" ")}
          >
            <CutName
              text={entry.name}
              highlight={nameMatch}
              tooltip={
                undecodable
                  ? `${entry.name} — ${undecodableNameExplanation(entry)}`
                  : entry.isSymlink
                    ? entry.symlinkTarget
                      ? `${entry.name} — symbolic link → ${entry.symlinkTarget}`
                      : `${entry.name} — symbolic link`
                    : entry.name
              }
            />
          </span>
          {undecodable && (
            <FileWarning
              size={ICON_SIZE.sm}
              className="file-browser__undecodable-icon"
              aria-hidden="true"
              data-testid={`file-row-undecodable-${entry.name}`}
            />
          )}
          {entry.isSymlink && entry.symlinkTarget && (
            <FileRowSymlinkTarget name={entry.name} target={entry.symlinkTarget} />
          )}
        </span>
      </span>
      {/* Data columns, aligned under the Modified / Size headers (#5623). A
          cell stays (blank) when its entry has no value, so columns line up. */}
      {columns.modified && <FileModifiedCell modified={entry.modified} />}
      {columns.size && <span className="file-browser__cell file-browser__size">{sizeLabel}</span>}
    </>
  );
}

/**
 * A file row's Modified cell: the compact age, with the full time in the
 * shared tooltip (#9919), never a native `title`. The tooltip mounts on the
 * first hover, so a long listing costs no tooltip root per row until then.
 */
function FileModifiedCell({ modified }: { modified?: string | null }) {
  const [armed, setArmed] = useState(false);
  const full = formatAbsoluteTime(modified);
  const cell = (
    <span
      className="file-browser__cell file-browser__modified"
      onPointerEnter={full && !armed ? () => setArmed(true) : undefined}
    >
      {modified ? formatCompactAge(modified) : ""}
    </span>
  );
  if (!armed || !full) return cell;
  return (
    <Tooltip content={full} side="top">
      {cell}
    </Tooltip>
  );
}

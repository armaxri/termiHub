import type { KeyboardEvent, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { ROW_FOCUS_CLASS, rowClassName, Tooltip, TooltipLines } from "@/components/ui";
import { rowTooltipPlacement } from "@/components/ui/rowTooltipPlacement";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { CutName } from "@/components/ui/TruncatedText";
import { FileRowCells, fileRowAccessibleName } from "@/components/Sidebar/FileRowCells";
import type { FileEntry } from "@/types/connection";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { isImeComposing } from "@/utils/imeComposition";
import { parentDir } from "@/utils/paths";
import "./FileList.css";

/** The picker shows names only: no Modified / Size columns. */
const NAME_ONLY = { modified: false, size: false } as const;

/** One row of a folder picker: a listed folder, or a named place (Up, a bookmark). */
export interface FolderPickerRow {
  /** Unique within its list. */
  key: string;
  /** The folder the row names. */
  path: string;
  /** A listed folder, drawn with the file list's row cells. */
  entry?: FileEntry;
  /** Otherwise its glyph and words. */
  icon?: LucideIcon;
  label?: string;
  /** Screen-reader name, when the words alone do not say it. */
  ariaLabel?: string;
  /** Lines of its shared tooltip (e.g. a bookmark's name and folder, #9874). */
  tooltipLines?: string[];
  testId: string;
  /** A click opens the folder rather than picking it (Up). */
  opensOnClick?: boolean;
}

/** Props for {@link FolderPickerRows}. */
interface FolderPickerRowsProps {
  /** The list's accessible name. */
  label: string;
  rows: FolderPickerRow[];
  /** A click on a row. */
  onPick: (path: string) => void;
  /** A double-click on a row (e.g. open the folder). */
  onOpen?: (path: string) => void;
  /** Enter on a row; without it Enter is a click. */
  onConfirm?: (path: string) => void;
  /** The folder drawn selected. */
  selected?: string | null;
  /** A status line after the rows (e.g. "No sub-folders"); the caller decides when. */
  empty?: ReactNode;
}

/** The Up row of a folder listed at `path`: the file browser's `upFolder` glyph and words. */
export function upFolderRow(path: string, testId: string): FolderPickerRow {
  return {
    key: "..",
    path: parentDir(path),
    icon: MEANING_ICONS.upFolder,
    label: "Go up one folder",
    testId,
    opensOnClick: true,
  };
}

/** A listed sub-folder's row. */
export function folderEntryRow(entry: FileEntry, path: string, testId: string): FolderPickerRow {
  return { key: path, path, entry, testId };
}

/**
 * The rows of a folder picker (#8479, #10184): each drawn with the file list's
 * row look and option, a listed folder with `FileRowCells` like the file
 * browser's rows, and a named place (Up, a bookmark, a recent folder) with its
 * glyph. Used by the remote-desktop "Upload to folder" picker and the file
 * browser's Move to… / Copy to… dialog alike.
 */
export function FolderPickerRows({
  label,
  rows,
  onPick,
  onOpen,
  onConfirm,
  selected = null,
  empty,
}: FolderPickerRowsProps) {
  const handleKeyDown = (e: KeyboardEvent, path: string) => {
    if (!onConfirm || isImeComposing(e) || e.key !== "Enter") return;
    e.preventDefault();
    onConfirm(path);
  };
  return (
    <ul className="folder-picker__list" aria-label={label}>
      {rows.map((row) => {
        const isSelected = selected !== null && row.path === selected;
        const button = (
          <button
            type="button"
            className={`${ROW_FOCUS_CLASS} file-list__option`}
            onClick={() => (row.opensOnClick && onOpen ? onOpen(row.path) : onPick(row.path))}
            onDoubleClick={onOpen ? () => onOpen(row.path) : undefined}
            onKeyDown={(e) => handleKeyDown(e, row.path)}
            aria-label={row.ariaLabel ?? (row.entry ? fileRowAccessibleName(row.entry) : undefined)}
            aria-pressed={selected === null ? undefined : isSelected}
            data-testid={row.testId}
          >
            {row.entry ? (
              <FileRowCells entry={row.entry} columns={NAME_ONLY} />
            ) : (
              <>
                {row.icon && (
                  <row.icon size={ICON_SIZE.md} className="file-browser__icon" aria-hidden="true" />
                )}
                <span className="file-browser__name">
                  <CutName text={row.label ?? row.path} />
                </span>
              </>
            )}
          </button>
        );
        return (
          <li key={row.key} className={`file-list__row ${rowClassName({ selected: isSelected })}`}>
            {row.tooltipLines ? (
              <Tooltip
                content={<TooltipLines lines={row.tooltipLines} />}
                side="right"
                placeAt={rowTooltipPlacement}
                closeOnLeave
              >
                {button}
              </Tooltip>
            ) : (
              button
            )}
          </li>
        );
      })}
      {empty && <li className="folder-picker__status">{empty}</li>}
    </ul>
  );
}

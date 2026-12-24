import { MEANING_ICONS } from "@/utils/meaningIcons";
import { ROW_FOCUS_CLASS, rowClassName } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { FileRowCells, fileRowAccessibleName } from "@/components/Sidebar/FileRowCells";
import { parentDir } from "@/utils/paths";
import type { RemoteFolderListing } from "./browseRemoteFiles";
import "@/components/FileList/FileList.css";

/** The picker shows names only: no Modified / Size columns. */
const NAME_ONLY = { modified: false, size: false } as const;

/** The class pair of one picker row: the file list's row and option (#8479). */
const ROW_CLASS = `file-list__row ${rowClassName()}`;
const OPTION_CLASS = `${ROW_FOCUS_CLASS} file-list__option`;

/** Props for {@link RemoteDesktopFolderRows}. */
interface RemoteDesktopFolderRowsProps {
  /** The folder listed. */
  listing: RemoteFolderListing;
  /** Open a folder (its parent, or a sub-folder). */
  onOpen: (path: string) => void;
}

/**
 * The "Upload to folder" picker's rows (#8479): Up with the file browser's
 * `upFolder` glyph and words, then each sub-folder drawn with the file list's
 * row look and `FileRowCells`, the same as the file browser's rows.
 */
export function RemoteDesktopFolderRows({ listing, onOpen }: RemoteDesktopFolderRowsProps) {
  return (
    <ul className="rd-folder-picker__list" aria-label={`Folders in ${listing.path}`}>
      {listing.path !== "/" && (
        <li className={ROW_CLASS}>
          <button
            type="button"
            className={OPTION_CLASS}
            onClick={() => onOpen(parentDir(listing.path))}
            data-testid="remote-desktop-folder-picker-up"
          >
            <MEANING_ICONS.upFolder
              size={ICON_SIZE.md}
              className="file-browser__icon"
              aria-hidden="true"
            />
            <span className="file-browser__name">Go up one folder</span>
          </button>
        </li>
      )}
      {listing.folders.map((folder) => (
        <li key={folder.path} className={ROW_CLASS}>
          <button
            type="button"
            className={OPTION_CLASS}
            onClick={() => onOpen(folder.path)}
            aria-label={fileRowAccessibleName(folder)}
            data-testid="remote-desktop-folder-picker-entry"
          >
            <FileRowCells entry={folder} columns={NAME_ONLY} />
          </button>
        </li>
      ))}
      {listing.folders.length === 0 && <li className="rd-folder-picker__status">No sub-folders</li>}
    </ul>
  );
}

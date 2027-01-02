import {
  FolderPickerRows,
  folderEntryRow,
  upFolderRow,
  type FolderPickerRow,
} from "@/components/FileList/FolderPickerRows";
import type { RemoteFolderListing } from "./browseRemoteFiles";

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
 * row look and `FileRowCells` — the shared {@link FolderPickerRows}, the same
 * as the Move to… dialog's (#10184). A click opens the folder.
 */
export function RemoteDesktopFolderRows({ listing, onOpen }: RemoteDesktopFolderRowsProps) {
  const rows: FolderPickerRow[] = [
    ...(listing.path !== "/" ? [upFolderRow(listing.path, "remote-desktop-folder-picker-up")] : []),
    ...listing.folders.map((folder) =>
      folderEntryRow(folder, folder.path, "remote-desktop-folder-picker-entry")
    ),
  ];
  return (
    <FolderPickerRows
      label={`Folders in ${listing.path}`}
      rows={rows}
      onPick={onOpen}
      empty={listing.folders.length === 0 ? "No sub-folders" : undefined}
    />
  );
}

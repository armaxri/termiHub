import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bookmark, History } from "lucide-react";
import { Spinner } from "@/components/ui";
import {
  FolderPickerRows,
  folderEntryRow,
  upFolderRow,
  type FolderPickerRow,
} from "@/components/FileList/FolderPickerRows";
import { moveDestinations } from "@/hooks/moveDestinations";
import { bookmarksForScope, useFileBookmarksStore } from "@/store/fileBookmarksStore";
import type { FileEntry } from "@/types/connection";
import { listingFailureMessage } from "@/utils/fileOpError";
import { compareNames } from "@/utils/locale";
import { getBasename, isRootDir } from "@/utils/paths";
import { displayAddress } from "@/utils/rawPath";
import { entryAddress } from "@/utils/undecodableName";
import { FileListingError } from "./FileListingError";

/** Props for {@link MoveToPicker}. */
interface MoveToPickerProps {
  /** Whether the dialog is open: each opening starts again in `currentPath`. */
  open: boolean;
  /** The folder the file browser shows. */
  currentPath: string;
  /** The listing the browser already has for `currentPath` (no list call needed). */
  folders?: readonly FileEntry[];
  /** List another folder, for Up and opening a sub-folder. */
  listFolders?: (dir: string) => Promise<FileEntry[]>;
  /** The host's bookmark scope: its bookmarks and recent destinations. */
  bookmarkScope: string | null;
  /** The items moved: never offered as a destination. */
  excluded: ReadonlySet<string>;
  /** The folder the field names, drawn selected. */
  selected: string | null;
  /** A row was clicked: the field names it. */
  onPick: (path: string) => void;
  /** Enter on a row: move there. */
  onConfirm: (path: string) => void;
}

type ListState =
  | { status: "none" }
  | { status: "loading"; dir: string }
  | { status: "ready"; dir: string; folders: FileEntry[] }
  | { status: "error"; dir: string; message: string };

/** The sub-folders of a listing, by name, without the items being moved. */
function subFolders(entries: readonly FileEntry[], excluded: ReadonlySet<string>): FileEntry[] {
  return entries
    .filter((e) => e.isDirectory && !excluded.has(entryAddress(e)))
    .sort((a, b) => compareNames(a.name, b.name));
}

/** The browsed folder: starts in `currentPath`, then follows Up and opened folders. */
function useBrowsedFolder({
  open,
  currentPath,
  folders,
  listFolders,
  excluded,
}: Pick<MoveToPickerProps, "open" | "currentPath" | "folders" | "listFolders" | "excluded">) {
  const [list, setList] = useState<ListState>({ status: "none" });
  const request = useRef(0);
  // The parent passes fresh values each render; only an opening re-seeds.
  const latest = useRef({ folders, listFolders, excluded });
  latest.current = { folders, listFolders, excluded };

  const load = useCallback((dir: string) => {
    const { listFolders: list, excluded: skip } = latest.current;
    if (!list) return;
    const id = ++request.current;
    setList({ status: "loading", dir });
    list(dir)
      .then((entries) => {
        if (id === request.current)
          setList({ status: "ready", dir, folders: subFolders(entries, skip) });
      })
      .catch((err: unknown) => {
        if (id === request.current) {
          setList({ status: "error", dir, message: listingFailureMessage(err, dir) });
        }
      });
  }, []);

  useEffect(() => {
    if (!open) return;
    const { folders: shown, excluded: skip } = latest.current;
    request.current++;
    if (shown) setList({ status: "ready", dir: currentPath, folders: subFolders(shown, skip) });
    else load(currentPath);
  }, [open, currentPath, load]);

  return { list, load };
}

/**
 * Where Move to… / Copy to… can send the items (#10184), under the path
 * field: the host's recent destinations and its file bookmarks (short lists,
 * first), then Up and the browsed folder's sub-folders (a click names one, a
 * double-click opens it). Enter on a row moves there. The rows are the shared
 * {@link FolderPickerRows}, the same as the remote-desktop upload picker's.
 */
export function MoveToPicker({
  open,
  currentPath,
  folders,
  listFolders,
  bookmarkScope,
  excluded,
  selected,
  onPick,
  onConfirm,
}: MoveToPickerProps) {
  const { list, load } = useBrowsedFolder({ open, currentPath, folders, listFolders, excluded });
  const allBookmarks = useFileBookmarksStore((s) => s.bookmarks);
  const loaded = useFileBookmarksStore((s) => s.loaded);
  const loadBookmarks = useFileBookmarksStore((s) => s.load);

  useEffect(() => {
    if (open && !loaded) void loadBookmarks();
  }, [open, loaded, loadBookmarks]);

  const bookmarkRows = useMemo<FolderPickerRow[]>(
    () =>
      bookmarksForScope(allBookmarks, bookmarkScope).map((b) => {
        const name = displayAddress(b.name);
        const path = displayAddress(b.path);
        return {
          key: b.id,
          path: b.path,
          icon: Bookmark,
          label: name,
          ariaLabel: name === path ? `${name}, bookmark` : `${name}, bookmark, ${path}`,
          tooltipLines: name === path ? [path] : [name, path],
          testId: "move-to-bookmark",
        };
      }),
    [allBookmarks, bookmarkScope]
  );

  // Read once per opening: a move made meanwhile closes the dialog anyway.
  const recentRows = useMemo<FolderPickerRow[]>(
    () =>
      open
        ? moveDestinations(bookmarkScope).map((path) => ({
            key: path,
            path,
            icon: History,
            label: displayAddress(path),
            testId: "move-to-recent",
          }))
        : [],
    [open, bookmarkScope]
  );

  const openFolder = (path: string) => {
    onPick(path);
    load(path);
  };

  const folderRows: FolderPickerRow[] =
    list.status === "ready"
      ? [
          ...(isRootDir(list.dir) || !listFolders
            ? []
            : [upFolderRow(list.dir, "move-to-folder-up")]),
          ...list.folders.map((f) => folderEntryRow(f, entryAddress(f), "move-to-folder-entry")),
        ]
      : [];
  const browsedName = list.status === "none" ? "" : displayAddress(getBasename(list.dir));

  if (list.status === "none" && bookmarkRows.length === 0 && recentRows.length === 0) return null;

  return (
    <div className="folder-picker move-to-dialog__picker" data-testid="move-to-picker">
      {recentRows.length > 0 && (
        <section aria-label="Recent destinations">
          <h3 className="folder-picker__heading">Recent</h3>
          <FolderPickerRows
            label="Recent destinations"
            rows={recentRows}
            onPick={onPick}
            onOpen={listFolders ? openFolder : undefined}
            onConfirm={onConfirm}
            selected={selected}
          />
        </section>
      )}
      {bookmarkRows.length > 0 && (
        <section aria-label="Bookmarks">
          <h3 className="folder-picker__heading">Bookmarks</h3>
          <FolderPickerRows
            label="Bookmarks"
            rows={bookmarkRows}
            onPick={onPick}
            onOpen={listFolders ? openFolder : undefined}
            onConfirm={onConfirm}
            selected={selected}
          />
        </section>
      )}
      {list.status !== "none" && (
        <section aria-label="Folders">
          <h3 className="folder-picker__heading">{`Folders in ${browsedName}`}</h3>
          {list.status === "loading" && (
            <div className="folder-picker__status">
              <Spinner size="sm" label={null} />
              <span>Listing folders…</span>
            </div>
          )}
          {list.status === "error" && (
            <FileListingError
              error={list.message}
              onRetry={() => load(list.dir)}
              testIdPrefix="move-to-picker-error"
              data-testid="move-to-picker-error"
            />
          )}
          {list.status === "ready" && (
            <FolderPickerRows
              label={`Folders in ${browsedName}`}
              rows={folderRows}
              onPick={onPick}
              onOpen={listFolders ? openFolder : undefined}
              onConfirm={onConfirm}
              selected={selected}
              empty={list.folders.length === 0 ? "No sub-folders" : undefined}
            />
          )}
        </section>
      )}
    </div>
  );
}

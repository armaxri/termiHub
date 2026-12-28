import { useCallback, useEffect, useMemo } from "react";
import { Bookmark, BookmarkCheck, BookmarkMinus, BookmarkPlus, ListChecks } from "lucide-react";
import {
  toast,
  MenuGroup,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  Tooltip,
  TooltipLines,
} from "@/components/ui";
import { bookmarksForScope, useFileBookmarksStore } from "@/store/fileBookmarksStore";
import type { FileBookmark } from "@/types/fileBookmark";
import { FileBookmarksDialog } from "./FileBookmarksDialog";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { CutName } from "@/components/ui/TruncatedText";
import { rowTooltipPlacement } from "@/components/ui/rowTooltipPlacement";
import { displayAddress } from "@/utils/rawPath";

/** The current scope's bookmarks, the one for `currentPath`, and add/remove actions. */
function useScopedBookmarks(scope: string | null, currentPath: string) {
  const allBookmarks = useFileBookmarksStore((s) => s.bookmarks);
  const loaded = useFileBookmarksStore((s) => s.loaded);
  const load = useFileBookmarksStore((s) => s.load);
  const add = useFileBookmarksStore((s) => s.add);
  const remove = useFileBookmarksStore((s) => s.remove);

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  const bookmarks = useMemo(() => bookmarksForScope(allBookmarks, scope), [allBookmarks, scope]);
  const current = bookmarks.find((b) => b.path === currentPath) ?? null;

  const handleAdd = useCallback(async () => {
    if (!scope || !currentPath) return;
    try {
      await add(scope, currentPath);
    } catch (err) {
      toast.failure({ title: "Couldn't add bookmark", reason: err, retry: () => void handleAdd() });
    }
  }, [add, scope, currentPath]);

  const handleRemoveCurrent = useCallback(async () => {
    if (!current) return;
    try {
      await remove(current.id);
    } catch (err) {
      toast.failure({
        title: "Couldn't remove bookmark",
        reason: err,
        retry: () => void handleRemoveCurrent(),
      });
    }
  }, [remove, current]);

  return { bookmarks, current, handleAdd, handleRemoveCurrent };
}

/** Props of the shared bookmark menu rows. */
interface BookmarkEntriesProps {
  scope: string | null;
  currentPath: string;
  bookmarks: FileBookmark[];
  current: FileBookmark | null;
  onAdd: () => void;
  onRemoveCurrent: () => void;
  onNavigate: (path: string) => void;
  onManage: () => void;
}

/** The bookmark rows of the "Bookmarks ▸" sub-menu. */
/**
 * A bookmark's tooltip lines: its name and the folder it opens, or the folder
 * alone when the name is the folder.
 */
function bookmarkLines(b: FileBookmark): string[] {
  const name = displayAddress(b.name);
  const path = displayAddress(b.path);
  return name === path ? [path] : [name, path];
}

function BookmarkEntries({
  scope,
  currentPath,
  bookmarks,
  current,
  onAdd,
  onRemoveCurrent,
  onNavigate,
  onManage,
}: BookmarkEntriesProps) {
  if (scope === null) {
    return (
      <MenuItem disabled data-testid="file-bookmarks-unavailable">
        Bookmarks need a saved connection
      </MenuItem>
    );
  }
  return (
    <>
      {current ? (
        <MenuItem onSelect={onRemoveCurrent} data-testid="file-bookmarks-remove-current">
          <BookmarkMinus size={ICON_SIZE.sm} /> Remove bookmark for this folder
        </MenuItem>
      ) : (
        <MenuItem disabled={!currentPath} onSelect={onAdd} data-testid="file-bookmarks-add">
          <BookmarkPlus size={ICON_SIZE.sm} /> Bookmark this folder
        </MenuItem>
      )}
      <MenuSeparator />
      {bookmarks.length === 0 ? (
        <MenuItem disabled data-testid="file-bookmarks-empty">
          No bookmarks yet
        </MenuItem>
      ) : (
        <MenuGroup aria-label="Bookmarked folders">
          {bookmarks.map((b) => (
            // Its name and folder beside the row, in the shared tooltip
            // (#9874). A raw folder (#7824) shows its text, never its
            // address (#7867).
            <Tooltip
              key={b.id}
              content={<TooltipLines lines={bookmarkLines(b)} />}
              side="right"
              placeAt={rowTooltipPlacement}
              closeOnLeave
            >
              <MenuItem
                className="file-bookmarks__item"
                onSelect={() => onNavigate(b.path)}
                data-testid={`file-bookmark-item-${b.id}`}
              >
                {b.id === current?.id ? (
                  <BookmarkCheck size={ICON_SIZE.sm} aria-hidden="true" />
                ) : (
                  <Bookmark size={ICON_SIZE.sm} aria-hidden="true" />
                )}
                <span className="file-bookmarks__name">
                  <CutName text={displayAddress(b.name)} />
                </span>
              </MenuItem>
            </Tooltip>
          ))}
        </MenuGroup>
      )}
      <MenuSeparator />
      <MenuItem
        disabled={bookmarks.length === 0}
        onSelect={onManage}
        data-testid="file-bookmarks-manage"
      >
        <ListChecks size={ICON_SIZE.sm} /> Manage bookmarks…
      </MenuItem>
    </>
  );
}

/** Props for {@link FileBookmarksSubmenu}. */
export interface FileBookmarksSubmenuProps {
  /** The current connection's bookmark scope; `null` when it cannot be scoped. */
  scope: string | null;
  /** The directory the browser is showing. */
  currentPath: string;
  /** Navigate the browser to a bookmarked directory. */
  onNavigate: (path: string) => void;
  /**
   * Open the manage dialog. The sub-menu unmounts when its parent menu closes,
   * so the dialog lives with the caller ({@link FileBookmarksManageDialog}).
   */
  onManage: () => void;
  /** Test id of the sub-menu trigger row. */
  testId?: string;
}

/**
 * The bookmarks as a "Bookmarks ▸" sub-menu of another drop-down — the file
 * browser's and transfer panes' overflow "…" menu (#5520, #8315): bookmark /
 * un-bookmark the current folder, jump to a bookmark, and open the manage
 * dialog to rename or remove them (#3558).
 */
export function FileBookmarksSubmenu({
  scope,
  currentPath,
  onNavigate,
  onManage,
  testId = "file-browser-bookmarks",
}: FileBookmarksSubmenuProps) {
  const { bookmarks, current, handleAdd, handleRemoveCurrent } = useScopedBookmarks(
    scope,
    currentPath
  );
  return (
    <MenuSub>
      <MenuSubTrigger
        icon={current ? <BookmarkCheck size={ICON_SIZE.sm} /> : <Bookmark size={ICON_SIZE.sm} />}
        data-testid={testId}
      >
        Bookmarks
      </MenuSubTrigger>
      <MenuSubContent
        className="file-bookmarks__menu"
        sideOffset={4}
        data-testid="file-bookmarks-menu"
      >
        <BookmarkEntries
          scope={scope}
          currentPath={currentPath}
          bookmarks={bookmarks}
          current={current}
          onAdd={() => void handleAdd()}
          onRemoveCurrent={() => void handleRemoveCurrent()}
          onNavigate={onNavigate}
          onManage={onManage}
        />
      </MenuSubContent>
    </MenuSub>
  );
}

/** Props for {@link FileBookmarksManageDialog}. */
export interface FileBookmarksManageDialogProps {
  scope: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNavigate: (path: string) => void;
}

/** The manage dialog for one scope, owned by the caller of {@link FileBookmarksSubmenu}. */
export function FileBookmarksManageDialog({
  scope,
  open,
  onOpenChange,
  onNavigate,
}: FileBookmarksManageDialogProps) {
  const allBookmarks = useFileBookmarksStore((s) => s.bookmarks);
  const bookmarks = useMemo(() => bookmarksForScope(allBookmarks, scope), [allBookmarks, scope]);
  if (!open) return null;
  return (
    <FileBookmarksDialog
      open={open}
      onOpenChange={onOpenChange}
      bookmarks={bookmarks}
      onOpen={(path) => {
        onOpenChange(false);
        onNavigate(path);
      }}
    />
  );
}

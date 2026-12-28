import { useCallback, useMemo } from "react";
import { FolderOpen, Trash2 } from "lucide-react";
import {
  Button,
  DeleteMenuItem,
  InlineRenameInput,
  MenuItem,
  Modal,
  RenameMenuItem,
  RowMenu,
  Tooltip,
  toast,
  EmptyState,
  useModalPortalContainer,
  type InlineRenameInputProps,
} from "@/components/ui";
import { useFlatRovingNav, type FlatRovingItemProps } from "@/hooks/useFlatRovingNav";
import { useInlineRename } from "@/hooks/useInlineRename";
import { tf } from "@/i18n/catalog";
import { localKeyShortcut } from "@/services/localKeys";
import { useFileBookmarksStore } from "@/store/fileBookmarksStore";
import type { FileBookmark } from "@/types/fileBookmark";
import { quoteName } from "@/utils/joinWords";
import { displayAddress } from "@/utils/rawPath";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { CutName } from "@/components/ui/TruncatedText";
/** Props for {@link FileBookmarksDialog}. */
export interface FileBookmarksDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The current connection's bookmarks. */
  bookmarks: FileBookmark[];
  /** Navigate to a bookmark (the caller closes the dialog). */
  onOpen: (path: string) => void;
}

/**
 * Why `name` cannot be the new name of bookmark `id`: another of the
 * connection's bookmarks already has it (compared without case), or `null`.
 */
export function bookmarkNameError(
  bookmarks: readonly FileBookmark[],
  id: string,
  name: string
): string | null {
  const lower = name.trim().toLowerCase();
  const taken = bookmarks.some((b) => b.id !== id && b.name.trim().toLowerCase() === lower);
  return taken ? `A bookmark named ${quoteName(name.trim())} already exists.` : null;
}

/**
 * Manage one connection's file-browser bookmarks (#3558): open, rename and
 * remove. Rename is the shared inline rename of every saved-item list (#9688):
 * F2 or the row menu's Rename, Enter saves, Escape cancels, and leaving the
 * field keeps a valid typed name. Each row has the shared row menu.
 */
export function FileBookmarksDialog({
  open,
  onOpenChange,
  bookmarks,
  onOpen,
}: FileBookmarksDialogProps) {
  const rename = useFileBookmarksStore((s) => s.rename);
  const remove = useFileBookmarksStore((s) => s.remove);
  const shown = useMemo(() => bookmarks.map(shownBookmark), [bookmarks]);

  const renaming = useInlineRename({
    rename: async (id, name) => {
      try {
        await rename(id, name);
      } catch (err) {
        toast.failure({ title: "Couldn't rename bookmark", reason: err });
      }
    },
    validate: (id, name) => bookmarkNameError(shown, id, name),
    focusRow: (id) => nav.focusRow(shown.findIndex((b) => b.id === id)),
  });
  const renamingId = renaming.renamingId;

  // Escape while renaming cancels the rename; it must not also close the dialog.
  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next && renamingId) return;
      onOpenChange(next);
    },
    [onOpenChange, renamingId]
  );

  const handleRemove = async (b: FileBookmark) => {
    try {
      await remove(b.id);
    } catch (err) {
      toast.failure({
        title: "Couldn't remove bookmark",
        reason: err,
        retry: () => void handleRemove(b),
      });
    }
  };

  // The list's keys (#9688): arrows move, Enter opens, F2 renames, Delete
  // removes, Shift+F10 opens the row menu.
  const nav = useFlatRovingNav<FileBookmark, HTMLLIElement>(
    shown,
    (b) => b.name,
    (b) => onOpen(b.path),
    {
      onRename: (b) => renaming.start(b.id),
      onDelete: (b) => void handleRemove(b),
    }
  );

  return (
    <Modal
      open={open}
      onOpenChange={handleOpenChange}
      title="Bookmarks"
      description="Bookmarked folders for this connection"
      data-testid="file-bookmarks-dialog"
    >
      {bookmarks.length === 0 ? (
        <EmptyState title="No bookmarks for this connection." data-testid="file-bookmarks-empty" />
      ) : (
        <ul
          role="tree"
          className="file-bookmarks__list"
          aria-label="Bookmarked folders"
          onKeyDown={nav.onKeyDown}
        >
          {shown.map((b, index) => (
            <BookmarkRow
              key={b.id}
              bookmark={b}
              rowProps={nav.getItemProps(index)}
              rename={renaming.fieldFor(b.id, b.name)}
              onOpen={() => onOpen(b.path)}
              onRename={() => renaming.start(b.id)}
              onRemove={() => void handleRemove(b)}
            />
          ))}
        </ul>
      )}
    </Modal>
  );
}

interface BookmarkRowProps {
  bookmark: FileBookmark;
  /** The list's roving-focus props for this row (ref included). */
  rowProps: FlatRovingItemProps<HTMLLIElement>;
  /** The inline rename field while the row is being renamed. */
  rename?: InlineRenameInputProps;
  onOpen: () => void;
  onRename: () => void;
  onRemove: () => void;
}

/**
 * One bookmark: its name and folder, Open and Remove, and the shared row menu
 * (Open, Rename, Remove) on right-click, "…" and Shift+F10.
 */
function BookmarkRow({
  bookmark: b,
  rowProps,
  rename,
  onOpen,
  onRename,
  onRemove,
}: BookmarkRowProps) {
  // The dialog keeps pointer events and focus inside itself: its menus open in it.
  const container = useModalPortalContainer();
  const { ref, ...focusProps } = rowProps;
  const items = (
    <>
      <MenuItem
        icon={<FolderOpen size={ICON_SIZE.sm} />}
        shortcut={localKeyShortcut("listRow", "activate")}
        onSelect={onOpen}
        data-testid={`file-bookmark-menu-open-${b.id}`}
      >
        Open
      </MenuItem>
      <RenameMenuItem onSelect={onRename} testId={`file-bookmark-menu-rename-${b.id}`} />
      <DeleteMenuItem
        onSelect={onRemove}
        label="Remove"
        testId={`file-bookmark-menu-remove-${b.id}`}
      />
    </>
  );
  return (
    <RowMenu
      items={items}
      label={tf("rowMenu.more", { name: b.name })}
      disabled={rename !== undefined}
      container={container}
      buttonTestId={`file-bookmark-more-${b.id}`}
      contextTestId={`file-bookmark-context-menu-${b.id}`}
      dropdownTestId={`file-bookmark-dropdown-${b.id}`}
    >
      {(more) => (
        <li
          ref={ref}
          {...focusProps}
          className="file-bookmarks__row"
          aria-label={`${b.name}, ${displayAddress(b.path)}`}
          data-testid={`file-bookmark-row-${b.id}`}
        >
          <div className="file-bookmarks__text">
            {rename ? (
              <InlineRenameInput {...rename} testId="file-bookmark-rename-input" />
            ) : (
              <span className="file-bookmarks__name">
                <CutName text={b.name} tooltip />
              </span>
            )}
            {/* A cut path names itself whole in the shared tooltip (#9874). */}
            <span className="file-bookmarks__path">
              <CutName text={displayAddress(b.path)} tooltip />
            </span>
          </div>
          {!rename && (
            <>
              <Tooltip content="Open" side="top">
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<FolderOpen size={ICON_SIZE.sm} />}
                  aria-label={`Open ${b.name}`}
                  onClick={onOpen}
                  data-testid={`file-bookmark-open-${b.id}`}
                />
              </Tooltip>
              <Tooltip content="Remove" side="top">
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Trash2 size={ICON_SIZE.sm} />}
                  aria-label={`Remove ${b.name}`}
                  onClick={onRemove}
                  data-testid={`file-bookmark-remove-${b.id}`}
                />
              </Tooltip>
              {more}
            </>
          )}
        </li>
      )}
    </RowMenu>
  );
}

/**
 * `b` with its name as shown: a bookmark saved before #7867 inside a raw
 * folder was named with the raw address itself. Its path stays the address.
 */
function shownBookmark(b: FileBookmark): FileBookmark {
  return { ...b, name: displayAddress(b.name) };
}

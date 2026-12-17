import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUp, RefreshCw } from "lucide-react";
import {
  Button,
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  EmptyState,
  Spinner,
  Tooltip,
} from "@/components/ui";
import {
  FileListEmpty,
  FileListRow,
  FileRenameSlot,
  useFileDropTarget,
  useFileList,
  type FileListKeyContext,
} from "@/components/FileList";
import { DROP_LIST_OVER_CLASS } from "@/hooks/useListReorder";
import { FileBookmarksMenu } from "@/components/Sidebar/FileBookmarksMenu";
import { FileBrowserHistoryButtons } from "@/components/Sidebar/FileBrowserHistoryButtons";
import {
  FileBrowserPathBar,
  historyMouseButton,
  historyShortcut,
  isEditPathShortcut,
  type FileBrowserPathBarHandle,
} from "@/components/Sidebar/FileBrowserPathBar";
import { SelectionCountLine } from "@/components/Sidebar/SelectionCountLine";
import { useFileListView } from "@/hooks/useFileListView";
import type { PaneSide } from "@/services/paneTransfer";
import { useAppStore } from "@/store/appStore";
import type { FileEntry } from "@/types/connection";
import {
  fileListEditKey,
  nextFileSort,
  resolveShowHiddenFiles,
  type FileSortKey,
  type SortDirection,
} from "@/utils/fileBrowserNav";
import { getPlatform, isMac } from "@/utils/platform";
import { tf } from "@/i18n/catalog";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { isRootPath, type PaneListing } from "./usePaneListing";
import { paneSwitchTarget } from "./paneSwitch";
import { PaneListHeader } from "./PaneListHeader";
import { PaneEntryIcon, PaneRowCells } from "./PaneRowCells";
import { PaneNewFolderItem, PaneRowMenuItems } from "./PaneRowMenu";
import { usePaneFileActions } from "./usePaneFileActions";

/** Focusable controls a pane offers when it has no list (the remote picker, Connect). */
const PANE_FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select, [tabindex="0"]';

/**
 * Move focus to the other pane of the same transfer view (#7175): its list's
 * cursor row, which each pane keeps, or — while that pane shows no rows (no
 * remote picked yet) — its first control. Returns whether focus moved.
 */
function focusTransferPane(from: HTMLElement, side: PaneSide): boolean {
  const panes = from.closest(".transfer-view__panes") ?? from.ownerDocument;
  const pane = panes.querySelector<HTMLElement>(`[data-testid="transfer-pane-${side}"]`);
  const list = pane?.querySelector<HTMLElement>(`[data-testid="transfer-pane-${side}-list"]`);
  const target =
    list?.querySelector<HTMLElement>('[role="option"][tabindex="0"]') ??
    pane?.querySelector<HTMLElement>(PANE_FOCUSABLE);
  if (!target) return false;
  target.focus();
  return true;
}

/** Props for {@link TransferPane}. */
export interface TransferPaneProps {
  side: PaneSide;
  /** Pane heading ("Local" or the remote tab's title). */
  title: string;
  listing: PaneListing;
  /** Told the selected entry paths whenever the selection changes. */
  onSelectionChange: (selected: ReadonlySet<string>) => void;
  /** Entry paths selected when the pane first lists (a gallery's still). */
  initialSelected?: readonly string[];
  /** Copy entries to the other pane (F5, or the view's copy buttons). */
  onCopy: (entries: FileEntry[]) => void;
  /** Whether copying out of this pane is currently possible. */
  canCopy: boolean;
  /**
   * Header controls shown in place of the title (the remote picker, which
   * names the connection itself, #6662). The title still labels the pane.
   */
  headerControls?: React.ReactNode;
  /** Shown instead of the listing when the pane has nothing to list. */
  placeholder?: React.ReactNode;
  /** An action under the placeholder, e.g. connecting a restored view's connection (#7071). */
  placeholderAction?: React.ReactNode;
  /**
   * The pane's bookmark scope, keyed like the sidebar file browser's
   * (`fileBookmarkScope`): `local` for the local pane, the remote tab's scope
   * for the remote pane (#3562). `null` shows the menu as unavailable.
   */
  bookmarkScope: string | null;
}

/**
 * One side of the dual-pane transfer view (#3558): the sidebar's
 * folding breadcrumb path bar (#5541; click the current folder or the empty
 * space after it, or press Cmd/Ctrl+L, to type a path), Up / Refresh, the
 * sidebar list's filter box and sort headers with a hidden-files toggle, and a
 * virtualized, keyboard-driven multi-select listbox (#6643) whose rows can be
 * dragged onto the other pane or onto a folder row in it.
 *
 * Keys (with the list focused): ↑/↓ move (Shift extends, Ctrl/Cmd moves the
 * cursor only), Home/End, Space toggles, Ctrl/Cmd+A selects all, Enter opens a
 * folder, Backspace goes up, F5 copies the selection to the other pane, F2
 * renames, Delete (Cmd+Backspace on macOS) deletes, Shift+F10 opens the row
 * menu. Typing a name jumps to the next row starting with it, like the sidebar
 * file browser, and ← / → move to the left / right pane's list (#7175).
 */
export function TransferPane({
  side,
  title,
  listing,
  onSelectionChange,
  initialSelected,
  onCopy,
  canCopy,
  headerControls,
  placeholder,
  placeholderAction,
  bookmarkScope,
}: TransferPaneProps) {
  const { path, loading, error } = listing;
  const [sort, setSort] = useState<{ key: FileSortKey; dir: SortDirection }>({
    key: "name",
    dir: "asc",
  });
  const [filterQuery, setFilterQuery] = useState("");
  // Each pane has its own toggle, seeded from the sidebar's preference
  // (unset shows hidden entries, #7145).
  const [showHidden, setShowHidden] = useState(() =>
    resolveShowHiddenFiles(useAppStore.getState().layoutConfig.showHiddenFiles)
  );
  const { displayEntries: entries, columns } = useFileListView(listing.entries, {
    showHidden,
    sort,
    filterQuery,
  });
  const pathBarRef = useRef<FileBrowserPathBarHandle>(null);
  const actions = usePaneFileActions(side, listing, side === "remote" ? title : null);
  const { setNodeRef: setDropRef, highlight: dropHighlight } = useFileDropTarget(
    `transfer-pane-${side}`,
    { type: "file-dest", destDir: path, origin: side }
  );

  const open = useCallback(
    (entry: FileEntry | undefined) => {
      if (entry?.isDirectory) void listing.navigate(entry.path);
    },
    [listing]
  );

  /** The pane's own keys (#6643, #7175): ← / →, F5, Delete. True when handled. */
  const handlePaneKey = (e: React.KeyboardEvent, { targets }: FileListKeyContext): boolean => {
    const switchTo = paneSwitchTarget(e, side);
    if (switchTo) {
      e.preventDefault();
      focusTransferPane(e.currentTarget as HTMLElement, switchTo);
      return true;
    }
    if (e.key === "F5") {
      e.preventDefault();
      if (canCopy && targets.length > 0) onCopy(targets);
      return true;
    }
    if (fileListEditKey(e) === "delete" && targets.length > 0) {
      e.preventDefault();
      actions.remove(targets);
      return true;
    }
    return false;
  };

  const list = useFileList({
    entries,
    onActivate: open,
    onNavigateUp: () => void listing.up(),
    onRename: actions.rename,
    validateRename: actions.validateRename,
    onKey: handlePaneKey,
  });
  const { selectedIds, selectMany, clearSelection } = list.selection;
  const { reset } = list;

  // A new directory starts with the cursor on its first row, no selection and
  // no filter. Only a real path change resets: StrictMode runs effects twice
  // on mount, and a second reset would clear the seeded selection below after
  // its once-only guard has already fired (#8011).
  const resetPathRef = useRef<string | null>(null);
  useEffect(() => {
    if (resetPathRef.current === path) return;
    resetPathRef.current = path;
    reset();
    setFilterQuery("");
  }, [path, reset]);

  // A gallery's still starts on a given selection. Only the first listing
  // takes it: once seeded, later listings keep their own selection.
  const seededRef = useRef(false);
  const hasEntries = listing.entries.length > 0;
  useEffect(() => {
    if (seededRef.current || !hasEntries) return;
    seededRef.current = true;
    if (initialSelected && initialSelected.length > 0) selectMany(initialSelected);
  }, [hasEntries, initialSelected, selectMany]);

  // The view's copy buttons act on the selection.
  useEffect(() => {
    onSelectionChange(selectedIds);
  }, [selectedIds, onSelectionChange]);

  const renderRows = () =>
    list.virtualizer.getVirtualItems().map((virtualRow) => {
      const index = virtualRow.index;
      const entry = entries[index];
      // The row being renamed is drawn by FileRenameSlot, outside the listbox.
      if (!entry || list.rename.renamingId === entry.path) return null;
      return (
        <FileListRow
          key={virtualRow.key}
          entry={entry}
          top={virtualRow.start}
          selected={selectedIds.has(entry.path)}
          current={index === list.activeIndex}
          rowRef={list.getRowRef(index)}
          onSecondary
          className="transfer-pane__row"
          testId={`transfer-pane-${side}-row-${entry.name}`}
          ariaKeyShortcuts={
            isMac()
              ? "Space Enter Backspace F5 F2 Delete Meta+Backspace Shift+F10 ArrowLeft ArrowRight"
              : "Space Enter Backspace F5 F2 Delete Control+Backspace Shift+F10 ArrowLeft ArrowRight"
          }
          onClick={(e) => list.onRowClick(index, e)}
          onContextMenu={() => list.onRowContextMenu(index)}
          onDoubleClick={() => open(entry)}
          dragEntries={list.dragEntriesOf(entry)}
          dragOrigin={side}
          menuItems={
            <PaneRowMenuItems
              side={side}
              entry={entry}
              targets={list.targetsOf(entry)}
              onOpen={open}
              onRename={(target) => list.rename.start(target.path)}
              onDelete={actions.remove}
              onNewFolder={actions.newFolder}
            />
          }
          menuLabel={tf("rowMenu.more", { name: entry.name })}
          menuTestId={`transfer-pane-${side}-actions-${entry.name}`}
        >
          <PaneRowCells entry={entry} columns={columns} />
        </FileListRow>
      );
    });

  const slot = list.renamingSlot;

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the pane's region catches Cmd/Ctrl+L and Back/Forward (keys and mouse buttons) bubbling up from its controls; it is not a control itself
    <section
      ref={setDropRef}
      className={`transfer-pane${dropHighlight === "valid" ? ` ${DROP_LIST_OVER_CLASS}` : ""}`}
      aria-label={`${title} files`}
      onKeyDown={(e) => {
        const step = historyShortcut(e);
        if (step) {
          e.preventDefault();
          void listing[step]();
          return;
        }
        if (!isEditPathShortcut(e)) return;
        e.preventDefault();
        pathBarRef.current?.startEditing();
      }}
      // The mouse's back / forward buttons step through the pane's history (#7101).
      onMouseUp={(e) => {
        const step = historyMouseButton(e);
        if (!step) return;
        e.preventDefault();
        void listing[step]();
      }}
      data-testid={`transfer-pane-${side}`}
    >
      <div className="transfer-pane__header">
        {/* A picker already names the pane's connection, so it replaces the
            title rather than repeating it beside a cut copy (#6662). */}
        {headerControls ?? <span className="transfer-pane__title">{title}</span>}
      </div>
      <div className="transfer-pane__toolbar">
        <div className="transfer-pane__nav">
          <FileBrowserHistoryButtons
            backTarget={listing.backTarget}
            forwardTarget={listing.forwardTarget}
            onBack={() => void listing.back()}
            onForward={() => void listing.forward()}
            testIdPrefix={`transfer-pane-${side}`}
            labelPrefix={title}
            disabled={!!placeholder}
          />
          <Tooltip content="Go up" side="top">
            <Button
              variant="ghost"
              size="sm"
              icon={<ArrowUp size={ICON_SIZE.sm} />}
              aria-label={`${title}: go up one folder`}
              disabled={!path || isRootPath(path)}
              onClick={() => void listing.up()}
              data-testid={`transfer-pane-${side}-up`}
            />
          </Tooltip>
        </div>
        <div className="transfer-pane__path">
          <FileBrowserPathBar
            ref={pathBarRef}
            currentPath={path}
            onNavigate={(target) => void listing.navigate(target)}
            testIdPrefix={`transfer-pane-${side}`}
            label={`${title} path`}
            disabled={!!placeholder || !path}
            dropTargets={false}
            localPlatform={side === "local" ? getPlatform() : undefined}
          />
        </div>
        <Tooltip content="Refresh" side="top">
          <Button
            variant="ghost"
            size="sm"
            icon={<RefreshCw size={ICON_SIZE.sm} />}
            aria-label={`${title}: refresh`}
            disabled={!!placeholder}
            onClick={() => void listing.refresh()}
            data-testid={`transfer-pane-${side}-refresh`}
          />
        </Tooltip>
        {!placeholder && (
          <FileBookmarksMenu
            scope={bookmarkScope}
            currentPath={path}
            onNavigate={(target) => void listing.navigate(target)}
            label={`${title}: bookmarks`}
            testId={`transfer-pane-${side}-bookmarks`}
          />
        )}
      </div>
      {!placeholder && (
        <PaneListHeader
          side={side}
          title={title}
          filterQuery={filterQuery}
          onFilterChange={setFilterQuery}
          showHidden={showHidden}
          onToggleHidden={() => setShowHidden((v) => !v)}
          sort={sort}
          onSort={(key) => setSort((prev) => nextFileSort(prev, key))}
          columns={columns}
        />
      )}
      {error && (
        <div
          className="transfer-pane__error"
          role="alert"
          data-testid={`transfer-pane-${side}-error`}
        >
          {error}
        </div>
      )}
      {placeholder ? (
        <EmptyState
          title={placeholder}
          action={placeholderAction}
          data-testid={`transfer-pane-${side}-placeholder`}
        />
      ) : (
        <>
          <ContextMenuRoot>
            <ContextMenuTrigger asChild>
              {/* Not a control: the listbox inside is. This catches its rows'
                  keys and a click on empty space. */}
              <div
                ref={list.listRef}
                className="transfer-pane__list"
                role="presentation"
                aria-busy={loading}
                onKeyDown={list.onKeyDown}
                onClick={list.onEmptyClick}
                data-testid={`transfer-pane-${side}-list`}
              >
                {loading && listing.entries.length === 0 ? (
                  <div className="transfer-pane__loading">
                    <Spinner size="sm" />
                  </div>
                ) : entries.length === 0 ? (
                  <FileListEmpty filtered={!!filterQuery} />
                ) : (
                  <div
                    className="file-list__inner transfer-pane__list-inner"
                    role="listbox"
                    aria-multiselectable="true"
                    aria-label={`${title}: ${path || "loading"}`}
                    style={{ height: list.virtualizer.getTotalSize() }}
                  >
                    {renderRows()}
                  </div>
                )}
                {slot && (
                  <FileRenameSlot
                    entry={slot.entry}
                    top={slot.top}
                    field={list.rename.fieldFor(slot.entry.path, slot.entry.name)!}
                    icon={<PaneEntryIcon entry={slot.entry} />}
                    testId={`transfer-pane-${side}-rename-input`}
                    hintTestId={`transfer-pane-${side}-rename-hint`}
                  />
                )}
              </div>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <PaneNewFolderItem side={side} onNewFolder={actions.newFolder} />
            </ContextMenuContent>
          </ContextMenuRoot>
          {selectedIds.size > 1 && (
            <SelectionCountLine
              count={selectedIds.size}
              onClear={clearSelection}
              noun="items"
              testIdPrefix={`transfer-pane-${side}-selected`}
            />
          )}
        </>
      )}
      {actions.dialogs}
    </section>
  );
}

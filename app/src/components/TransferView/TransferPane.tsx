import { useCallback, useEffect, useRef, useState } from "react";
import {
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  EmptyState,
  InlineStatus,
  MenuAfterCloseContext,
  Spinner,
  useMenuAfterClose,
} from "@/components/ui";
import {
  FileListEmpty,
  FileListRow,
  FileRenameSlot,
  OsFileDropTargetProvider,
  useFileDropTarget,
  useFileList,
  type FileListKeyContext,
} from "@/components/FileList";
import { DROP_LIST_OVER_CLASS } from "@/hooks/useListReorder";
import {
  FileBookmarksManageDialog,
  FileBookmarksSubmenu,
} from "@/components/Sidebar/FileBookmarksMenu";
import { FileBrowserActions } from "@/components/Sidebar/FileBrowserActions";
import {
  buildFileNavActions,
  copyPathAction,
  fileBookmarksAction,
  hiddenFilesAction,
  newFolderAction,
} from "@/components/Sidebar/fileBrowserHeaderActions";
import { FileDropOverlay } from "@/components/Sidebar/FileBrowser";
import { copyFileText, showEntryInFileManager } from "@/components/Sidebar/FileEntryMenuRows";
import { FileListingError } from "@/components/Sidebar/FileListingError";
import {
  FileEntryIcon,
  FileRowCells,
  fileRowAccessibleName,
} from "@/components/Sidebar/FileRowCells";
import {
  FileBrowserPathBar,
  historyMouseButton,
  historyShortcut,
  isFileUndoShortcut,
  isEditPathShortcut,
  type FileBrowserPathBarHandle,
} from "@/components/Sidebar/FileBrowserPathBar";
import { undoLastFileOp } from "@/utils/fileMoveUndo";
import { SelectionCountLine } from "@/components/Sidebar/SelectionCountLine";
import {
  AgentChangesBlockedContext,
  AgentReconnectingMenuNote,
  ChangesUnavailableReasonContext,
} from "@/components/Sidebar/AgentReconnectingMenuNote";
import { SessionLinkLine } from "@/components/SessionLink/sessionLinkNotice";
import { refuseAgentChangeWhileReconnecting } from "@/utils/agentReconnectingGate";
import { useFileListView } from "@/hooks/useFileListView";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import type { PaneSide } from "@/services/paneTransfer";
import { useAppStore } from "@/store/appStore";
import type { FileEntry } from "@/types/connection";
import {
  fileListEditKey,
  nextFileSort,
  resolveFileSort,
  resolveShowHiddenFiles,
  type FileListSort,
} from "@/utils/fileBrowserNav";
import { getPlatform, isMac } from "@/utils/platform";
import { t, tf } from "@/i18n/catalog";
import { currentFolderTextPathUnavailable, refuseUndecodable } from "@/utils/undecodableName";
import { hasBinaryExtension } from "@/utils/fileTextProbe";
import type { PaneListing } from "./usePaneListing";
import { paneSwitchTarget } from "./paneSwitch";
import { PaneListHeader, PaneSearch } from "./PaneListHeader";
import { PaneNewFolderItem, PaneRowMenuItems, paneClipboardPath } from "./PaneRowMenu";
import { usePaneFileActions } from "./usePaneFileActions";
import { usePaneEntryActions } from "./usePaneEntryActions";
import type { RemotePaneLink } from "./useRemotePaneLink";
import { useTransferPaneOsDrop, type TransferPaneOsDrop } from "./useTransferPaneOsDrop";
import { copyDisabledReason, type CopyBlocker } from "./TransferCopyButton";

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
  /** Copy entries to the other pane (F5, the row menu, or the view's copy buttons). */
  onCopy: (entries: FileEntry[]) => void;
  /** The other pane's name, for the row menu's "Copy to <name>" (#9598). */
  otherTitle: string;
  /**
   * Open a file of this pane in the editor (#9598): Enter, a double-click and
   * the row menu's Edit, as in the sidebar File browser.
   */
  onOpenFile: (entry: FileEntry) => void;
  /**
   * Why the view cannot copy out of this pane yet (no remote, a down link),
   * or `none`; F5 then says why, as the copy arrow does (#9291).
   */
  copyBlocker: CopyBlocker;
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
  /**
   * The remote pane's session link (#8938): while it is down or reconnecting
   * the pane shows the file browser's lost-link line with Reconnect, dims a
   * lost session's last listing and turns its changes off, saying why.
   */
  sessionLink?: RemotePaneLink;
  /** OS file drops onto the pane (#8999); without it the pane takes none. */
  osDrop?: TransferPaneOsDrop;
}

/**
 * One side of the dual-pane transfer view (#3558), drawn like the sidebar file
 * browser (#8315): its folding breadcrumb path bar (#5541; click the current
 * folder or the empty space after it, or press Cmd/Ctrl+L, to type a path),
 * its action row (Back, Forward, Up, Refresh, and a "…" menu with New folder,
 * Copy path, Bookmarks and "Show hidden files", #8390), a Copy path button at
 * the end of the path bar, its filter box and sort headers, and its row cells
 * in a virtualized, keyboard-driven multi-select listbox (#6643) whose rows can
 * be dragged onto the other pane or onto a folder row in it.
 *
 * Keys (with the list focused): ↑/↓ move (Shift extends, Ctrl/Cmd moves the
 * cursor only), Home/End, Space toggles, Ctrl/Cmd+A selects all, Enter opens a
 * folder or a file (as a double-click does, #9598), Backspace goes up, F5 copies the selection to the other pane, F2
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
  otherTitle,
  onOpenFile,
  copyBlocker,
  headerControls,
  placeholder,
  placeholderAction,
  bookmarkScope,
  sessionLink,
  osDrop,
}: TransferPaneProps) {
  const { path, loading, error } = listing;
  // Each pane opens with the last sort used in either pane (#10180), kept on
  // the layout config next to the hidden-files preference.
  const [sort, setPaneSort] = useState<FileListSort>(() =>
    resolveFileSort(useAppStore.getState().layoutConfig.transferSort)
  );
  const setSort = (next: FileListSort) => {
    setPaneSort(next);
    useAppStore.getState().updateLayoutConfig({ transferSort: next });
  };
  const [filterQuery, setFilterQuery] = useState("");
  // Each pane has its own toggle, seeded from the sidebar's preference
  // (unset shows hidden entries, #7145).
  const [showHidden, setShowHidden] = useState(() =>
    resolveShowHiddenFiles(useAppStore.getState().layoutConfig.showHiddenFiles)
  );
  const {
    visibleEntries,
    displayEntries: entries,
    columns,
  } = useFileListView(listing.entries, {
    showHidden,
    sort,
    filterQuery,
  });
  // The search hides every row the folder lists (#8572): the one sidebar
  // no-results block shows under the field instead of the list.
  // A search over a folder whose every row is hidden matches nothing too (#8805).
  const nothingMatches = filterQuery !== "" && entries.length === 0 && !loading && !error;
  const pathBarRef = useRef<FileBrowserPathBarHandle>(null);
  const reducedMotion = usePrefersReducedMotion();
  const [bookmarksManageOpen, setBookmarksManageOpen] = useState(false);
  // A new folder becomes the selected row once the list has it (#8931); the
  // list is built below, on these actions' rename.
  const revealRef = useRef<(name: string) => void>(() => {});
  const revealCreated = useCallback((name: string) => revealRef.current(name), []);
  const paneActions = usePaneFileActions(
    side,
    listing,
    side === "remote" ? title : null,
    revealCreated
  );
  // Permissions, owner, symlink, VS Code and terminal rows on this side (#9610).
  const entryActions = usePaneEntryActions(side, listing);
  // Why changes here are off (the session's link is down, #8938), or `null`.
  const changesBlocked = sessionLink?.changesUnavailable ?? null;
  const linkDown = sessionLink && sessionLink.link !== "up" ? sessionLink.link : null;
  const stale = linkDown === "failed" || linkDown === "ended";
  // Every path to a change (menu, key, header, empty folder) stops and says why.
  const refused = () => refuseAgentChangeWhileReconnecting(changesBlocked);
  const actions = {
    ...paneActions,
    remove: (entries: FileEntry[], options?: { permanent?: boolean }) => {
      if (!refused()) paneActions.remove(entries, options);
    },
    newFolder: () => {
      if (!refused()) paneActions.newFolder();
    },
  };
  // The empty space's menu opens the new-folder field once it has closed (#8803).
  const emptyMenu = useMenuAfterClose();
  const { setNodeRef: setDropRef, highlight: dropHighlight } = useFileDropTarget(
    `transfer-pane-${side}`,
    { type: "file-dest", destDir: path, origin: side }
  );
  // Files dropped from Finder or Explorer (#8999), as on the File browser.
  const {
    setSectionRef,
    isDragOver: osDragOver,
    dropDir: osDropDir,
  } = useTransferPaneOsDrop(osDrop, listing, setDropRef);

  // Why the last F5 copied nothing (#9291), shown and announced in the pane
  // until the selection, the folder or what blocks copies changes.
  const [copyRefusal, setCopyRefusal] = useState<{
    reason: string;
    selection: ReadonlySet<string>;
    path: string;
    blocker: CopyBlocker["kind"];
  } | null>(null);

  // The selection the list reports; read by `copyOrSayWhy` for its refusal.
  const selectionRef = useRef<ReadonlySet<string>>(new Set());
  /** Copy `targets` to the other pane, or say why not as the arrow does (#9291). */
  const copyOrSayWhy = (targets: FileEntry[]) => {
    const reason = copyDisabledReason(side, copyBlocker, targets.length);
    if (reason) {
      setCopyRefusal({ reason, selection: selectionRef.current, path, blocker: copyBlocker.kind });
    } else {
      onCopy(targets);
    }
  };

  /**
   * Enter, a double-click or the search's top hit (#9598), as in the sidebar
   * File browser: a folder opens in the pane; a file opens in the editor,
   * except one whose name says it is binary (#8661), which goes to the system
   * from the local pane (shown in its folder) and is copied to the local pane
   * from the remote one, as the sidebar offers it as a download.
   */
  const open = (entry: FileEntry | undefined) => {
    if (!entry || refuseUndecodable([entry], "open")) return;
    if (entry.isDirectory) {
      void listing.navigate(entry.path);
    } else if (!hasBinaryExtension(entry.name)) {
      onOpenFile(entry);
    } else if (side === "local") {
      void showEntryInFileManager(entry);
    } else {
      copyOrSayWhy([entry]);
    }
  };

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
      // Nothing to copy or nowhere to copy to says why, in the arrow's words.
      copyOrSayWhy(targets);
      return true;
    }
    const edit = fileListEditKey(e);
    if (changesBlocked && (e.key === "F2" || edit === "delete" || edit === "deletePermanently")) {
      e.preventDefault();
      refused();
      return true;
    }
    if ((edit === "delete" || edit === "deletePermanently") && targets.length > 0) {
      e.preventDefault();
      actions.remove(targets, { permanent: edit === "deletePermanently" });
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
  selectionRef.current = selectedIds;
  const copyRefusalShown =
    copyRefusal &&
    copyRefusal.selection === selectedIds &&
    copyRefusal.path === path &&
    copyRefusal.blocker === copyBlocker.kind
      ? copyRefusal.reason
      : null;
  const { reset } = list;
  revealRef.current = list.reveal;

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
          ariaLabel={fileRowAccessibleName(entry)}
          ariaKeyShortcuts={
            isMac()
              ? "Space Enter Backspace F5 F2 Delete Meta+Backspace Shift+Delete Meta+Alt+Backspace Shift+F10 ArrowLeft ArrowRight"
              : "Space Enter Backspace F5 F2 Delete Control+Backspace Shift+Delete Control+Alt+Backspace Shift+F10 ArrowLeft ArrowRight"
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
              otherTitle={otherTitle}
              copyBlocker={copyBlocker}
              onCopy={copyOrSayWhy}
              onOpen={open}
              onEdit={onOpenFile}
              onRename={(target) => {
                if (!refused()) list.rename.start(target.path);
              }}
              onDelete={actions.remove}
              rows={entryActions.rows}
            />
          }
          menuLabel={tf("rowMenu.more", { name: entry.name })}
          menuTestId={`transfer-pane-${side}-actions-${entry.name}`}
        >
          <FileRowCells entry={entry} columns={columns} query={filterQuery} />
        </FileListRow>
      );
    });

  const slot = list.renamingSlot;
  const prefix = `transfer-pane-${side}`;
  const navigateTo = (target: string) => void listing.navigate(target);
  // Copy path of the folder shown, as the sidebar's path bar and "…" menu
  // offer it (#8390); unavailable for a folder whose path is not text (#7852).
  const copyPathNote = path ? currentFolderTextPathUnavailable(path) : null;
  const copyCurrentPath = () => void copyFileText("path", paneClipboardPath(side, path));
  // The sidebar file browser's action row, in its order (#8315): the pinned
  // navigation, then New folder, Copy path, Bookmarks and "Show hidden files"
  // in the "…" menu (#8390).
  const headerActions = [
    ...buildFileNavActions({
      testIdPrefix: prefix,
      labelPrefix: title,
      currentPath: path,
      isLoading: loading,
      reducedMotion,
      backTarget: listing.backTarget,
      forwardTarget: listing.forwardTarget,
      onBack: () => void listing.back(),
      onForward: () => void listing.forward(),
      onNavigateUp: () => void listing.up(),
      onRefresh: () => void listing.refresh(),
      disabled: !!placeholder,
    }),
    ...(placeholder
      ? []
      : [
          newFolderAction(prefix, actions.newFolder, !path || !!changesBlocked, changesBlocked),
          copyPathAction(prefix, copyCurrentPath, copyPathNote),
          fileBookmarksAction(
            prefix,
            <FileBookmarksSubmenu
              scope={bookmarkScope}
              currentPath={path}
              onNavigate={navigateTo}
              onManage={() => setBookmarksManageOpen(true)}
              testId={`${prefix}-bookmarks`}
            />
          ),
        ]),
    hiddenFilesAction(prefix, showHidden, () => setShowHidden((v) => !v)),
  ];

  return (
    // The row menus read why changes are off from here (#8938), like the file browser's.
    <ChangesUnavailableReasonContext.Provider value={changesBlocked}>
      <AgentChangesBlockedContext.Provider value={changesBlocked !== null}>
        {/* A folder row under an OS drag draws the move-into look (#8999). */}
        <OsFileDropTargetProvider
          dir={osDropDir}
          refused={osDrop ? osDrop.refusal !== null : undefined}
        >
          {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the pane's region catches Cmd/Ctrl+L and Back/Forward (keys and mouse buttons) bubbling up from its controls; it is not a control itself */}
          <section
            ref={setSectionRef}
            className={`transfer-pane${dropHighlight === "valid" ? ` ${DROP_LIST_OVER_CLASS}` : ""}`}
            aria-label={`${title} files`}
            onKeyDown={(e) => {
              const step = historyShortcut(e);
              if (step) {
                e.preventDefault();
                void listing[step]();
                return;
              }
              // Cmd/Ctrl+Z undoes the last move or rename on this side (#9600).
              if (isFileUndoShortcut(e)) {
                if (listing.undoPlace && undoLastFileOp(listing.undoPlace)) e.preventDefault();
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
            {osDrop && osDragOver && (
              <FileDropOverlay
                refusal={osDrop.refusal}
                dropDir={osDropDir}
                mode={side === "local" ? "local" : "session"}
                currentPath={path}
                host={osDrop.host}
                testId={`${prefix}-drag-overlay`}
              />
            )}
            {/* A heading that is only the title goes once the panes stack (#9054). */}
            <div
              className={`transfer-pane__header${headerControls ? "" : " transfer-pane__header--title"}`}
            >
              {/* A picker already names the pane's connection, so it replaces the
            title rather than repeating it beside a cut copy (#6662). */}
              {headerControls ?? <span className="transfer-pane__title">{title}</span>}
            </div>
            {/* The path and action line, then the search: one line once the panes
                stack, the search folded to an icon at its end (#9061). */}
            <div className="transfer-pane__bars">
              <div className="file-browser__toolbar transfer-pane__toolbar">
                <div className="transfer-pane__path">
                  <FileBrowserPathBar
                    ref={pathBarRef}
                    currentPath={path}
                    onNavigate={navigateTo}
                    testIdPrefix={prefix}
                    label={`${title} path`}
                    onCopyPath={copyCurrentPath}
                    copyPathUnavailable={copyPathNote}
                    disabled={!!placeholder || !path}
                    dropTargets={false}
                    localPlatform={side === "local" ? getPlatform() : undefined}
                  />
                </div>
                <FileBrowserActions
                  actions={headerActions}
                  folder={path || undefined}
                  note={changesBlocked}
                  testIdPrefix={prefix}
                  toolbarLabel={`${title}: file actions`}
                  overflowLabel={`${title}: more actions`}
                />
              </div>
              {!placeholder && (
                <PaneSearch
                  side={side}
                  filterQuery={filterQuery}
                  onFilterChange={setFilterQuery}
                  onActivateTopHit={() => open(entries[0])}
                  hasItems={visibleEntries.length > 0 || filterQuery !== ""}
                  nothingMatches={nothingMatches}
                />
              )}
            </div>
            <FileBookmarksManageDialog
              scope={bookmarkScope}
              open={bookmarksManageOpen}
              onOpenChange={setBookmarksManageOpen}
              onNavigate={navigateTo}
            />
            {!placeholder && (
              <PaneListHeader
                side={side}
                nothingMatches={nothingMatches}
                sort={sort}
                onSort={(key) => setSort(nextFileSort(sort, key))}
                columns={columns}
              />
            )}
            {linkDown && sessionLink && (
              <SessionLinkLine
                link={linkDown}
                host={sessionLink.host}
                reconnect={sessionLink.reconnect}
                startNewShell={sessionLink.startNewShell}
                waitingTransfers={sessionLink.waitingTransfers}
                testIdPrefix={prefix}
              />
            )}
            {error && (
              <FileListingError
                error={error}
                onRetry={listing.retry}
                onDismiss={listing.dismissError}
                testIdPrefix={`transfer-pane-${side}-error`}
                currentFolder={path}
                sessionLineShown={linkDown !== null}
                data-testid={`transfer-pane-${side}-error`}
              />
            )}
            {placeholder ? (
              <EmptyState
                title={placeholder}
                action={placeholderAction}
                data-testid={`transfer-pane-${side}-placeholder`}
              />
            ) : (
              <>
                {/* "3 selected · Clear" above the rows, under the column header, as
                    in every list (#10047). */}
                <SelectionCountLine
                  count={selectedIds.size}
                  onClear={clearSelection}
                  noun="items"
                  testIdPrefix={`transfer-pane-${side}-selected`}
                />
                <ContextMenuRoot>
                  <ContextMenuTrigger asChild>
                    {/* Not a control: the listbox inside is. This catches its rows'
                  keys and a click on empty space. */}
                    <div
                      ref={list.listRef}
                      className={`transfer-pane__list${stale ? " file-browser__list--stale" : ""}`}
                      // The session is gone: the rows are the last known listing.
                      data-stale={stale || undefined}
                      role="presentation"
                      aria-busy={loading}
                      onKeyDown={list.onKeyDown}
                      onClick={list.onEmptyClick}
                      data-testid={`transfer-pane-${side}-list`}
                    >
                      {/* While a listing failed, the last folder's rows are not
                    shown under the error as if they were its contents (#8389). */}
                      {!error && actions.newFolderSlot}
                      {error ? null : loading && listing.entries.length === 0 ? (
                        <div className="transfer-pane__loading">
                          <Spinner size="sm" />
                        </div>
                      ) : entries.length === 0 ? (
                        // A search that hides every row says so under its field (#8572).
                        nothingMatches || actions.newFolderSlot ? null : (
                          <FileListEmpty
                            testIdPrefix={`transfer-pane-${side}`}
                            hiddenCount={listing.entries.length - visibleEntries.length}
                            onShowHidden={() => setShowHidden(true)}
                            actions={
                              path
                                ? [
                                    {
                                      label: t("files.list.newFolder"),
                                      onClick: actions.newFolder,
                                      testId: `transfer-pane-${side}-empty-new-folder`,
                                    },
                                  ]
                                : []
                            }
                          />
                        )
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
                          slotRef={slot.slotRef}
                          field={list.rename.fieldFor(slot.entry.path, slot.entry.name)!}
                          icon={<FileEntryIcon entry={slot.entry} />}
                          testId={`transfer-pane-${side}-rename-input`}
                          hintTestId={`transfer-pane-${side}-rename-hint`}
                        />
                      )}
                    </div>
                  </ContextMenuTrigger>
                  <ContextMenuContent onCloseAutoFocus={emptyMenu.onCloseAutoFocus}>
                    <MenuAfterCloseContext.Provider value={emptyMenu}>
                      <AgentReconnectingMenuNote blocked={changesBlocked !== null} />
                      <PaneNewFolderItem side={side} onNewFolder={actions.newFolder} />
                    </MenuAfterCloseContext.Provider>
                  </ContextMenuContent>
                </ContextMenuRoot>
              </>
            )}
            {/* Mounted empty so a refused F5 is announced as it fills (#9291). */}
            <InlineStatus
              kind="info"
              message={copyRefusalShown}
              testId={`${prefix}-copy-refusal`}
            />
            {actions.dialogs}
            {entryActions.dialogs}
          </section>
        </OsFileDropTargetProvider>
      </AgentChangesBlockedContext.Provider>
    </ChangesUnavailableReasonContext.Provider>
  );
}

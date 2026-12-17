import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowUp, RefreshCw } from "lucide-react";
import {
  Button,
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  EmptyState,
  Spinner,
  Tooltip,
  ROW_LIST_CLASS,
} from "@/components/ui";
import { FileBookmarksMenu } from "@/components/Sidebar/FileBookmarksMenu";
import { FileBrowserHistoryButtons } from "@/components/Sidebar/FileBrowserHistoryButtons";
import {
  FileBrowserPathBar,
  historyMouseButton,
  historyShortcut,
  isEditPathShortcut,
  type FileBrowserPathBarHandle,
} from "@/components/Sidebar/FileBrowserPathBar";
import { useFileListView } from "@/hooks/useFileListView";
import type { PaneSide } from "@/services/paneTransfer";
import { useAppStore } from "@/store/appStore";
import type { FileEntry } from "@/types/connection";
import { eventKeyMatches } from "@/services/keybindings";
import {
  fileListEditKey,
  findTypeAheadIndex,
  nextFileSort,
  resolveShowHiddenFiles,
  typeAheadActive,
  typeAheadAppend,
  type TypeAheadState,
  type FileSortKey,
  type SortDirection,
} from "@/utils/fileBrowserNav";
import { isContextMenuShortcut, openContextMenuFromKeyboard } from "@/utils/contextMenuKey";
import { clock } from "@/utils/clock";
import { isMac } from "@/utils/platform";
import { isRootPath, type PaneListing } from "./usePaneListing";
import { nextPaneCursor, paneSwitchTarget, rangeSelection } from "./paneSelection";
import type { PaneDropData } from "./paneDnd";
import { PaneListHeader } from "./PaneListHeader";
import { PaneRow } from "./PaneRow";
import { PaneNewFolderItem, PaneRowMenuItems } from "./PaneRowMenu";
import { usePaneFileActions } from "./usePaneFileActions";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { getPlatform } from "@/utils/platform";

/**
 * Fixed row height in px, matching `.transfer-pane__row`'s CSS height: the
 * list is virtualized (#6643) and a uniform height keeps the windowing exact.
 */
const ROW_HEIGHT = 26;

/** Extra rows rendered above/below the viewport so fast scrolls stay smooth. */
const ROW_OVERSCAN = 8;

/** Focusable controls a pane offers when it has no list (the remote picker, Connect). */
const PANE_FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select, [tabindex="0"]';

/**
 * Move focus to the other pane of the same transfer view (#7175): its list,
 * which keeps its own cursor, or — while that pane shows no list (no remote
 * picked yet) — its first control. Returns whether focus moved.
 */
export function focusTransferPane(from: HTMLElement, side: PaneSide): boolean {
  const panes = from.closest(".transfer-view__panes") ?? from.ownerDocument;
  const pane = panes.querySelector<HTMLElement>(`[data-testid="transfer-pane-${side}"]`);
  const target =
    pane?.querySelector<HTMLElement>(`[data-testid="transfer-pane-${side}-list"]`) ??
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
  /** Selected entry paths. */
  selected: ReadonlySet<string>;
  /**
   * Replaces the selection. Pass a stable function (a state setter or a
   * `useCallback`): a new identity counts as a reset and clears the selection.
   */
  onSelectedChange: (next: Set<string>) => void;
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
  selected,
  onSelectedChange,
  onCopy,
  canCopy,
  headerControls,
  placeholder,
  placeholderAction,
  bookmarkScope,
}: TransferPaneProps) {
  const { path, loading, error } = listing;
  const baseId = useId();
  const [active, setActive] = useState(0);
  const [anchor, setAnchor] = useState(0);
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
  const listRef = useRef<HTMLDivElement>(null);
  const typeAhead = useRef<TypeAheadState>({ buffer: "", ts: 0 });
  const pathBarRef = useRef<FileBrowserPathBarHandle>(null);
  const actions = usePaneFileActions(side, listing, side === "remote" ? title : null);
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `transfer-pane-${side}`,
    data: { side } satisfies PaneDropData,
  });
  const rowVirtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: ROW_OVERSCAN,
    getItemKey: (index) => entries[index]?.path ?? index,
    useScrollendEvent: true,
  });

  // A new directory starts with the cursor on its first row, no selection and
  // no filter.
  useEffect(() => {
    setActive(0);
    setAnchor(0);
    setFilterQuery("");
    onSelectedChange(new Set());
  }, [path, onSelectedChange]);

  // Filtering or hiding rows drops them from the selection (a copy never takes
  // a row the user cannot see) and keeps the cursor inside the list. Only a
  // change of the shown rows prunes, so the selection is read through a ref.
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  useEffect(() => {
    setActive((a) => Math.max(0, Math.min(a, entries.length - 1)));
    const shown = new Set(entries.map((e) => e.path));
    const current = [...selectedRef.current];
    if (current.some((p) => !shown.has(p))) {
      onSelectedChange(new Set(current.filter((p) => shown.has(p))));
    }
  }, [entries, onSelectedChange]);

  // Keep the cursor's row mounted and in view (rows are windowed).
  useEffect(() => {
    if (active < entries.length) rowVirtualizer.scrollToIndex(active);
  }, [active, entries.length, rowVirtualizer]);

  const selectedEntries = useCallback((): FileEntry[] => {
    const picked = entries.filter((e) => selected.has(e.path));
    if (picked.length > 0) return picked;
    return entries[active] ? [entries[active]] : [];
  }, [entries, selected, active]);

  /** What a row's actions act on: the selection when the row is in it. */
  const targetsOf = (entry: FileEntry): FileEntry[] =>
    selected.has(entry.path) ? entries.filter((x) => selected.has(x.path)) : [entry];

  const open = useCallback(
    (entry: FileEntry | undefined) => {
      if (entry?.isDirectory) void listing.navigate(entry.path);
    },
    [listing]
  );

  const moveCursor = (e: React.KeyboardEvent, next: number) => {
    const mod = e.ctrlKey || e.metaKey;
    setActive(next);
    if (e.shiftKey) {
      onSelectedChange(rangeSelection(entries, anchor, next));
    } else if (!mod) {
      setAnchor(next);
      onSelectedChange(new Set(entries[next] ? [entries[next].path] : []));
    }
  };

  /** The row-action keys (#6643): F2, Delete, Shift+F10. True when handled. */
  const handleActionKey = (e: React.KeyboardEvent, entry: FileEntry | undefined): boolean => {
    if (!entry) return false;
    if (e.key === "F2") {
      actions.rename(entry);
    } else if (fileListEditKey(e) === "delete") {
      actions.remove(selectedEntries());
    } else if (isContextMenuShortcut(e)) {
      const row = document.getElementById(`${baseId}-row-${active}`);
      if (row) openContextMenuFromKeyboard(row);
    } else {
      return false;
    }
    e.preventDefault();
    return true;
  };

  /**
   * Type-ahead (#7175), as in the sidebar file browser: a printable key with no
   * Ctrl/Alt/Cmd moves the cursor to the next row whose name starts with what
   * was typed. Space joins a name being typed and toggles the row otherwise.
   * True when handled.
   */
  const handleTypeAhead = (e: React.KeyboardEvent): boolean => {
    if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return false;
    const now = clock.now();
    if (e.key === " " && !typeAheadActive(typeAhead.current, now)) return false;
    e.preventDefault();
    const buffer = typeAheadAppend(typeAhead.current, e.key, now);
    const idx = findTypeAheadIndex(entries, (x) => x.name, buffer, active, buffer.length === 1);
    if (idx >= 0) {
      setActive(idx);
      setAnchor(idx);
      onSelectedChange(new Set([entries[idx].path]));
    }
    return true;
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const next = nextPaneCursor(e.key, active, entries.length);
    if (next !== null) {
      e.preventDefault();
      moveCursor(e, next);
      return;
    }
    const switchTo = paneSwitchTarget(e, side);
    if (switchTo) {
      e.preventDefault();
      if (listRef.current) focusTransferPane(listRef.current, switchTo);
      return;
    }
    const entry = entries[active];
    if (handleActionKey(e, entry)) return;
    if (handleTypeAhead(e)) return;
    if (e.key === " " && entry) {
      e.preventDefault();
      const toggled = new Set(selected);
      if (toggled.has(entry.path)) toggled.delete(entry.path);
      else toggled.add(entry.path);
      setAnchor(active);
      onSelectedChange(toggled);
    } else if ((e.ctrlKey || e.metaKey) && eventKeyMatches(e, "a")) {
      e.preventDefault();
      onSelectedChange(new Set(entries.map((x) => x.path)));
    } else if (e.key === "Enter") {
      e.preventDefault();
      open(entry);
    } else if (e.key === "Backspace") {
      e.preventDefault();
      void listing.up();
    } else if (e.key === "F5") {
      e.preventDefault();
      const toCopy = selectedEntries();
      if (canCopy && toCopy.length > 0) onCopy(toCopy);
    }
  };

  const handleRowClick = (index: number, e: React.MouseEvent) => {
    const entry = entries[index];
    listRef.current?.focus();
    setActive(index);
    if (e.shiftKey) {
      onSelectedChange(rangeSelection(entries, anchor, index));
      return;
    }
    setAnchor(index);
    if (e.ctrlKey || e.metaKey) {
      const toggled = new Set(selected);
      if (toggled.has(entry.path)) toggled.delete(entry.path);
      else toggled.add(entry.path);
      onSelectedChange(toggled);
    } else {
      onSelectedChange(new Set([entry.path]));
    }
  };

  const handleRowContextMenu = (index: number) => {
    const entry = entries[index];
    listRef.current?.focus();
    setActive(index);
    if (!selected.has(entry.path)) {
      setAnchor(index);
      onSelectedChange(new Set([entry.path]));
    }
  };

  const renderRows = () =>
    rowVirtualizer.getVirtualItems().map((virtualRow) => {
      const index = virtualRow.index;
      const entry = entries[index];
      if (!entry) return null;
      const targets = targetsOf(entry);
      return (
        <PaneRow
          key={virtualRow.key}
          side={side}
          entry={entry}
          id={`${baseId}-row-${index}`}
          active={index === active}
          selected={selected.has(entry.path)}
          dragEntries={targets}
          columns={columns}
          top={virtualRow.start}
          onClick={(e) => handleRowClick(index, e)}
          onContextMenu={() => handleRowContextMenu(index)}
          onOpen={() => open(entry)}
          menu={
            <PaneRowMenuItems
              side={side}
              entry={entry}
              targets={targets}
              onOpen={open}
              onRename={actions.rename}
              onDelete={actions.remove}
              onNewFolder={actions.newFolder}
            />
          }
        />
      );
    });

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the pane's region catches Cmd/Ctrl+L and Back/Forward (keys and mouse buttons) bubbling up from its controls; it is not a control itself
    <section
      ref={setDropRef}
      className={`transfer-pane${isOver ? " transfer-pane--drop-target" : ""}`}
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
        <ContextMenuRoot>
          <ContextMenuTrigger asChild>
            <div
              ref={listRef}
              className={`${ROW_LIST_CLASS} transfer-pane__list`}
              role="listbox"
              aria-multiselectable="true"
              aria-label={`${title}: ${path || "loading"}`}
              aria-busy={loading}
              aria-activedescendant={entries.length > 0 ? `${baseId}-row-${active}` : undefined}
              // The list's keys, from the shared table in services/localKeys.ts.
              aria-keyshortcuts={
                isMac()
                  ? "Space Enter Backspace F5 F2 Delete Meta+Backspace Shift+F10 ArrowLeft ArrowRight"
                  : "Space Enter Backspace F5 F2 Delete Control+Backspace Shift+F10 ArrowLeft ArrowRight"
              }
              tabIndex={0}
              onKeyDown={handleKeyDown}
              data-testid={`transfer-pane-${side}-list`}
            >
              {loading && listing.entries.length === 0 ? (
                <div className="transfer-pane__loading">
                  <Spinner size="sm" />
                </div>
              ) : entries.length === 0 ? (
                <EmptyState title={filterQuery ? "No files match the filter" : "Empty folder"} />
              ) : (
                <div
                  className="transfer-pane__list-inner"
                  role="presentation"
                  style={{ height: rowVirtualizer.getTotalSize() }}
                >
                  {renderRows()}
                </div>
              )}
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <PaneNewFolderItem side={side} onNewFolder={actions.newFolder} />
          </ContextMenuContent>
        </ContextMenuRoot>
      )}
      {actions.dialogs}
    </section>
  );
}

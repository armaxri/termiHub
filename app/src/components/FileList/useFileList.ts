import { useCallback, useMemo, useRef } from "react";
import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import { useInlineRename, type InlineRename } from "@/hooks/useInlineRename";
import { useRovingListNav } from "@/hooks/useRovingListNav";
import { useTreeSelection, type TreeSelectionResult } from "@/hooks/useTreeSelection";
import type { FileEntry } from "@/types/connection";
import { eventKeyMatches } from "@/services/keybindings";
import { clock } from "@/utils/clock";
import { typeAheadActive, typeAheadAppend, type TypeAheadState } from "@/utils/fileBrowserNav";
import { isImeComposing } from "@/utils/imeComposition";
import { FILE_ROW_HEIGHT, isTextFieldTarget, nextFileListCursor } from "./fileListKeys";

/** Extra rows rendered above/below the viewport so fast scrolls stay smooth. */
const ROW_OVERSCAN = 8;

/** What a surface's own keys see of the list (see {@link FileListOptions.onKey}). */
export interface FileListKeyContext {
  /** The row under the keyboard cursor, if any. */
  cursor: FileEntry | undefined;
  /** What a row action acts on: the selection, or the cursor's row without one. */
  targets: FileEntry[];
}

/** Options of {@link useFileList}. */
export interface FileListOptions {
  /** The rows in display order (hidden filter, sort and text filter applied). */
  entries: FileEntry[];
  /** A row's unique key; the entry's path when left out. */
  keyOf?: (entry: FileEntry) => string;
  /** Enter or a double-click: open a folder (or a file). */
  onActivate: (entry: FileEntry) => void;
  /** Backspace / Alt+←: go up one folder. */
  onNavigateUp: () => void;
  /** Save a rename that the inline field confirmed. */
  onRename: (entry: FileEntry, name: string) => void | Promise<unknown>;
  /** Reject a new name with a message, or `null` to accept it. */
  validateRename?: (entry: FileEntry, name: string) => string | null;
  /**
   * The surface's own keys (copy, delete, F5, the pane switch), tried before
   * the list's. Return true when the key was handled.
   */
  onKey?: (e: React.KeyboardEvent, list: FileListKeyContext) => boolean;
}

/** What {@link useFileList} gives a surface. */
export interface FileList {
  /** The scroll container's ref. */
  listRef: React.RefObject<HTMLDivElement>;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  /** The roving cursor's row index. */
  activeIndex: number;
  /** Ref callback for the option of row `index`. */
  getRowRef: (index: number) => (el: HTMLButtonElement | null) => void;
  /** Move the cursor (and keyboard focus) to row `index`. */
  focusRow: (index: number) => void;
  selection: TreeSelectionResult;
  /** The selected rows, in display order. */
  selectedEntries: FileEntry[];
  /** What a row action acts on: the selection, or the cursor's row without one. */
  actionTargets: () => FileEntry[];
  /** What acting on `entry` acts on: the selection when the row is in it. */
  targetsOf: (entry: FileEntry) => FileEntry[];
  /** What dragging `entry` carries: the whole multi-selection when the row is in it. */
  dragEntriesOf: (entry: FileEntry) => FileEntry[];
  keyOf: (entry: FileEntry) => string;
  /** A click on row `index`: plain selects it, Shift extends, Ctrl/Cmd toggles. */
  onRowClick: (index: number, e: React.MouseEvent) => void;
  /** A right-click on row `index`: selects it unless it already is (the menu acts on the selection). */
  onRowContextMenu: (index: number) => void;
  /** The list's keys; put it on the element around the rows. */
  onKeyDown: (e: React.KeyboardEvent) => void;
  /** A click on the list's empty space clears the selection. */
  onEmptyClick: (e: React.MouseEvent) => void;
  /** Start a new folder's listing: no selection, the cursor at the top. */
  reset: () => void;
  rename: InlineRename;
  /** Where the rename field goes: over the renamed row's slot while it is in the window. */
  renamingSlot: { entry: FileEntry; top: number } | null;
}

const byPath = (entry: FileEntry) => entry.path;

/**
 * The one file list (#7911) of the File browser and the Transfer panes: a
 * virtualized listbox with roving keyboard focus (`useRovingListNav`), the
 * tree's selection model (`useTreeSelection`), type-ahead and inline rename
 * (`useInlineRename`). Each surface adds its own actions through `onKey` and
 * the row menu; everything a user does to move, select and rename behaves the
 * same in both.
 *
 * Keys: ↑/↓, PageUp/PageDown, Home/End move (Shift extends the selection,
 * Ctrl/Cmd moves the cursor only); Space toggles the cursor's row (or joins a
 * name being typed); Ctrl/Cmd+A selects all; Escape clears; Enter opens;
 * Backspace goes up; F2 renames; typing jumps to a matching name.
 */
export function useFileList({
  entries,
  keyOf = byPath,
  onActivate,
  onNavigateUp,
  onRename,
  validateRename,
  onKey,
}: FileListOptions): FileList {
  const listRef = useRef<HTMLDivElement>(null);
  const ids = useMemo(() => entries.map(keyOf), [entries, keyOf]);
  const selection = useTreeSelection(ids);
  const { selectedIds, selectSingle, extendTo, toggleItem, clearSelection, selectAll } = selection;
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => FILE_ROW_HEIGHT,
    overscan: ROW_OVERSCAN,
    // Keyed by the address, so selection and focus survive scroll remounts.
    getItemKey: (index) => ids[index] ?? index,
    // Reset `isScrolling` from the native `scrollend` event where there is one.
    useScrollendEvent: true,
  });
  const nav = useRovingListNav<FileEntry, HTMLButtonElement>(entries, (e) => e.name, {
    onScrollToIndex: (index) => virtualizer.scrollToIndex(index),
  });
  const { activeIndex, setActiveIndex, focusRow, makeKeyDownHandler, reset: resetCursor } = nav;
  // Mirrors the type-ahead buffer, so Space joins a name being typed.
  const typeAhead = useRef<TypeAheadState>({ buffer: "", ts: 0 });

  const indexOf = useCallback((id: string) => ids.indexOf(id), [ids]);
  const byId = useCallback((id: string) => entries[indexOf(id)], [entries, indexOf]);

  const selectedEntries = useMemo(
    () => entries.filter((e) => selectedIds.has(keyOf(e))),
    [entries, selectedIds, keyOf]
  );
  const actionTargets = useCallback((): FileEntry[] => {
    if (selectedEntries.length > 0) return selectedEntries;
    const cursor = entries[activeIndex];
    return cursor ? [cursor] : [];
  }, [selectedEntries, entries, activeIndex]);
  const targetsOf = useCallback(
    (entry: FileEntry) => (selectedIds.has(keyOf(entry)) ? selectedEntries : [entry]),
    [selectedIds, selectedEntries, keyOf]
  );
  const dragEntriesOf = useCallback(
    (entry: FileEntry) =>
      selectedIds.has(keyOf(entry)) && selectedEntries.length > 1 ? selectedEntries : [entry],
    [selectedIds, selectedEntries, keyOf]
  );

  const rename = useInlineRename({
    rename: (id, name) => {
      const entry = byId(id);
      if (entry) return onRename(entry, name);
    },
    validate: (id, name) => {
      const entry = byId(id);
      return entry && validateRename ? validateRename(entry, name) : null;
    },
    focusRow: (id) => {
      const index = indexOf(id);
      if (index >= 0) focusRow(index);
    },
  });

  const reset = useCallback(() => {
    clearSelection();
    resetCursor();
  }, [clearSelection, resetCursor]);

  const moveCursor = (next: number, e: React.KeyboardEvent) => {
    const from = ids[activeIndex];
    focusRow(next);
    if (e.shiftKey) extendTo(ids[next], from);
    else if (!(e.ctrlKey || e.metaKey)) selectSingle(ids[next]);
  };

  const roving = makeKeyDownHandler({
    onActivate: (entry) => onActivate(entry),
    onNavigateUp,
    onRename: (entry) => rename.start(keyOf(entry)),
    onSelectAll: selectAll,
    onClearSelection: clearSelection,
    // Shift+arrow ranges are handled above; the hook never extends.
    getAnchorIndex: () => -1,
    onSelectRange: () => {},
    onSelectSingle: (entry) => selectSingle(keyOf(entry)),
  });

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (isTextFieldTarget(e.target) || isImeComposing(e) || e.defaultPrevented) return;
    const cursor = entries[activeIndex];
    if (onKey?.(e, { cursor, targets: actionTargets() })) return;
    // Select all by the physical A key, on any layout (#4374).
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key.length === 1 || e.code === "KeyA")) {
      if (eventKeyMatches(e, "a")) {
        e.preventDefault();
        selectAll();
      }
      if (e.key.toLowerCase() === "a" || e.code === "KeyA") return;
    }
    const next = e.altKey ? null : nextFileListCursor(e.key, activeIndex, entries.length);
    if (next !== null) {
      e.preventDefault();
      moveCursor(next, e);
      return;
    }
    const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (printable) {
      const now = clock.now();
      if (e.key === " " && !typeAheadActive(typeAhead.current, now)) {
        e.preventDefault();
        if (cursor) toggleItem(keyOf(cursor));
        return;
      }
      typeAheadAppend(typeAhead.current, e.key, now);
      e.preventDefault();
    }
    roving(e);
  };

  const onRowClick = (index: number, e: React.MouseEvent) => {
    const id = ids[index];
    if (id === undefined) return;
    // Focus follows the click, also where a click does not focus a button (WebKit).
    focusRow(index);
    selection.handleItemClick(id, e);
  };

  const onRowContextMenu = (index: number) => {
    const id = ids[index];
    if (id === undefined) return;
    setActiveIndex(index);
    if (!selectedIds.has(id)) selectSingle(id);
  };

  const onEmptyClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target === e.currentTarget || target.classList.contains("file-list__inner")) {
      clearSelection();
    }
  };

  // Not memoized: the virtualizer's window moves with every scroll.
  let renamingSlot: FileList["renamingSlot"] = null;
  if (rename.renamingId !== null) {
    for (const row of virtualizer.getVirtualItems()) {
      if (ids[row.index] === rename.renamingId) {
        renamingSlot = { entry: entries[row.index], top: row.start };
        break;
      }
    }
  }

  return {
    listRef,
    virtualizer,
    activeIndex,
    getRowRef: nav.getRowRef,
    focusRow,
    selection,
    selectedEntries,
    actionTargets,
    targetsOf,
    dragEntriesOf,
    keyOf,
    onRowClick,
    onRowContextMenu,
    onKeyDown,
    onEmptyClick,
    reset,
    rename,
    renamingSlot,
  };
}

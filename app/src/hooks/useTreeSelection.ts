import { useState, useCallback, useEffect, useMemo } from "react";

/** An item row, with the run control and "…" beside it: a click there is not on empty space. */
const ITEM_ROW_SELECTOR = ".connection-tree__item, .connection-tree__item-row";

export interface TreeSelectionResult {
  /**
   * The selection. A multi-selection only ever holds rows that are visible now
   * (#6838): rows hidden by a filter or a collapsed folder are dropped, so a
   * bulk action can never reach a row the user cannot see as selected. A single
   * selected row may be hidden — the sidebar marks the active tab's connection
   * inside a collapsed folder that way (#5706) — but never joins a bulk.
   */
  selectedIds: Set<string>;
  handleItemClick: (itemId: string, event: React.MouseEvent) => void;
  /**
   * A click on the list's empty space (or a folder line) clears the selection,
   * in every list (#9723): wire it as the `role="tree"` element's `onClick`.
   * A click on an item row, or on its run control or "…", keeps it.
   */
  handleAreaClick: (event: React.MouseEvent) => void;
  clearSelection: () => void;
  selectSingle: (itemId: string) => void;
  /** Add or remove one row, keeping the rest (Ctrl/Cmd+Click, Ctrl/Cmd+Space). */
  toggleItem: (itemId: string) => void;
  /**
   * Select the visible range from the anchor to `itemId` (Shift+Click,
   * Shift+Arrow). Without a visible anchor, `fromId` (the row focus left) is
   * the anchor; without that, the range is `itemId` alone.
   */
  extendTo: (itemId: string, fromId?: string | null) => void;
  /** Select every visible row (Ctrl/Cmd+A). */
  selectAll: () => void;
  /**
   * Select exactly the visible rows among `itemIds` (e.g. the copies a
   * duplicate made, #6841); the last of them is the range anchor.
   */
  selectMany: (itemIds: readonly string[]) => void;
}

/** `ids` without the ones not in `visible`; the same set when nothing is hidden. */
function visibleOnly(ids: Set<string>, visible: ReadonlySet<string>): Set<string> {
  for (const id of ids) {
    if (!visible.has(id)) return new Set([...ids].filter((v) => visible.has(v)));
  }
  return ids;
}

/**
 * Manages multi-select state for a connection tree (Ctrl/Cmd+Click toggle,
 * Shift+Click range, click-on-empty deselect), plus the keyboard equivalents
 * the caller binds (#6838).
 *
 * Escape is not handled here (#9721). The list's own row key handler
 * (`useRovingListNav`'s `onClearSelection`, shared by every list) clears on
 * Escape, so only an Escape pressed in the list clears it. An Escape that
 * closes a dialog, a menu or a field elsewhere leaves the selection alone.
 *
 * @param flatVisibleIds - Item IDs in current visual order, used for ranges and
 *   to drop rows that left the view from a multi-selection.
 */
export function useTreeSelection(flatVisibleIds: string[]): TreeSelectionResult {
  const [rawSelectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [lastSelectedId, setLastSelectedId] = useState<string | null>(null);
  const visibleSet = useMemo(() => new Set(flatVisibleIds), [flatVisibleIds]);

  // Drop hidden rows from a multi-selection as soon as they leave the view
  // (filter typed, folder collapsed, row deleted). The memo applies it in the
  // same render; the effect makes it stick, so re-showing a row does not bring
  // it back into the selection behind the user's back.
  const selectedIds = useMemo(
    () => (rawSelectedIds.size > 1 ? visibleOnly(rawSelectedIds, visibleSet) : rawSelectedIds),
    [rawSelectedIds, visibleSet]
  );
  useEffect(() => {
    if (selectedIds !== rawSelectedIds) setSelectedIds(selectedIds);
  }, [selectedIds, rawSelectedIds]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setLastSelectedId(null);
  }, []);

  const selectSingle = useCallback((itemId: string) => {
    setSelectedIds(new Set([itemId]));
    setLastSelectedId(itemId);
  }, []);

  const toggleItem = useCallback(
    (itemId: string) => {
      setSelectedIds((prev) => {
        // A hidden single selection (#5706) never joins a multi-selection.
        const next = new Set([...prev].filter((id) => visibleSet.has(id)));
        if (next.has(itemId)) next.delete(itemId);
        else next.add(itemId);
        return next;
      });
      setLastSelectedId(itemId);
    },
    [visibleSet]
  );

  const extendTo = useCallback(
    (itemId: string, fromId?: string | null) => {
      const targetIdx = flatVisibleIds.indexOf(itemId);
      if (targetIdx < 0) return;
      let anchorIdx = lastSelectedId ? flatVisibleIds.indexOf(lastSelectedId) : -1;
      if (anchorIdx < 0 && fromId) {
        anchorIdx = flatVisibleIds.indexOf(fromId);
        if (anchorIdx >= 0) setLastSelectedId(fromId);
      }
      if (anchorIdx < 0) {
        setSelectedIds(new Set([itemId]));
        setLastSelectedId(itemId);
        return;
      }
      const [start, end] = anchorIdx < targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx];
      setSelectedIds(new Set(flatVisibleIds.slice(start, end + 1)));
    },
    [flatVisibleIds, lastSelectedId]
  );

  const selectAll = useCallback(() => {
    setSelectedIds(new Set(flatVisibleIds));
  }, [flatVisibleIds]);

  const selectMany = useCallback(
    (itemIds: readonly string[]) => {
      const shown = itemIds.filter((id) => visibleSet.has(id));
      setSelectedIds(new Set(shown));
      setLastSelectedId(shown[shown.length - 1] ?? null);
    },
    [visibleSet]
  );

  const handleItemClick = useCallback(
    (itemId: string, event: React.MouseEvent) => {
      if (event.ctrlKey || event.metaKey) {
        toggleItem(itemId);
      } else if (event.shiftKey && lastSelectedId) {
        const anchorIdx = flatVisibleIds.indexOf(lastSelectedId);
        if (anchorIdx >= 0) extendTo(itemId);
      } else {
        selectSingle(itemId);
      }
    },
    [flatVisibleIds, lastSelectedId, toggleItem, extendTo, selectSingle]
  );

  const handleAreaClick = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as HTMLElement;
      // A click in a menu or dialog portaled out of the tree bubbles here
      // through React, but it is not a click on the tree's empty space (#9721).
      if (!(e.currentTarget as Node).contains(target)) return;
      if (!target.closest(ITEM_ROW_SELECTOR)) clearSelection();
    },
    [clearSelection]
  );

  return {
    selectedIds,
    handleItemClick,
    handleAreaClick,
    clearSelection,
    selectSingle,
    toggleItem,
    extendTo,
    selectAll,
    selectMany,
  };
}

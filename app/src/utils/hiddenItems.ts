/**
 * Items a deferred delete hides while its Undo window runs (#6831, #7909).
 * Kept apart from `undoableDelete` so it pulls in no UI.
 */
import { useMemo } from "react";
import { create, type StoreApi, type UseBoundStore } from "zustand";

/** Items hidden while their delete waits out the Undo window. */
export interface HiddenItems {
  /** Ids no list shows: deleted, or inside their Undo window. */
  ids: string[];
  hide: (id: string) => void;
  show: (id: string) => void;
}

/** A store of {@link HiddenItems}, one per kind of item. */
export type HiddenSet = UseBoundStore<StoreApi<HiddenItems>>;

/** Every set created, so tests can start from nothing hidden. */
const allSets: HiddenSet[] = [];

/**
 * A set of items a deferred delete hides (#6831, #7909). A delete hides the
 * item at once; Undo or a failed commit shows it again. A committed id stays:
 * ids are never reused, and a list that refreshes late still hides it.
 */
export function createHiddenSet(): HiddenSet {
  const store = create<HiddenItems>((set) => ({
    ids: [],
    hide: (id) => set((s) => (s.ids.includes(id) ? s : { ids: [...s.ids, id] })),
    show: (id) => set((s) => ({ ids: s.ids.filter((d) => d !== id) })),
  }));
  allSets.push(store);
  return store;
}

/** Show every hidden item again (test setup: no hidden item leaks between tests). */
export function resetHiddenSets(): void {
  for (const set of allSets) set.setState({ ids: [] });
}

/** `items` without the ones in `hiddenIds`. */
export function withoutHidden<T>(
  items: readonly T[],
  hiddenIds: readonly string[],
  idOf: (item: T) => string
): T[] {
  if (hiddenIds.length === 0) return items as T[];
  return items.filter((item) => !hiddenIds.includes(idOf(item)));
}

/** An item's `id`: the accessor most lists hide by. */
export function itemId(item: { id: string }): string {
  return item.id;
}

/**
 * The items a list shows: all but the ones `hidden` holds. Pass a stable
 * `idOf` (a module-level function such as {@link itemId}).
 */
export function useWithoutHidden<T>(
  hidden: HiddenSet,
  items: readonly T[],
  idOf: (item: T) => string
): T[] {
  const ids = hidden((s) => s.ids);
  return useMemo(() => withoutHidden(items, ids, idOf), [items, ids, idOf]);
}

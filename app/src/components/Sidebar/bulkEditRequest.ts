import { create } from "zustand";

interface BulkEditRequest {
  /**
   * The connection tree's multi-selection, in tree order, while it holds two
   * or more visible rows; empty otherwise. Published by the tree so the
   * command palette can offer "Edit N connections…" for it.
   */
  selection: readonly string[];
  /** The connections the bulk edit dialog is open for, or `null` when closed. */
  editIds: readonly string[] | null;
  publishSelection: (ids: readonly string[]) => void;
  /** Open the dialog for `ids` (two or more). */
  open: (ids: readonly string[]) => void;
  close: () => void;
}

/**
 * "Edit N connections…" (#7231): the tree publishes its selection here, and
 * the tree menu or the command palette asks for the bulk edit dialog, which the
 * connection tree shows.
 */
export const useBulkEditRequest = create<BulkEditRequest>((set) => ({
  selection: [],
  editIds: null,
  publishSelection: (ids) =>
    set((s) =>
      s.selection.length === ids.length && s.selection.every((id, i) => id === ids[i])
        ? s
        : { selection: [...ids] }
    ),
  open: (ids) => set({ editIds: ids.length > 1 ? [...ids] : null }),
  close: () => set({ editIds: null }),
}));

/** The tree menu and palette label for a bulk edit of `count` connections. */
export function bulkEditLabel(count: number): string {
  return `Edit ${count} connections…`;
}

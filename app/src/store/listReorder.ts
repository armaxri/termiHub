import { toast } from "@/components/ui";
import { applyReorderMove, type ReorderMove } from "@/hooks/useListReorder";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";

/** What {@link reorderAndPersist} needs from a list's slice. */
export interface ListReorderTarget<T extends { id: string }> {
  /** The list's full stored order, now. */
  current: () => readonly T[];
  /** Show a new order at once (and to put the old one back on failure). */
  apply: (items: T[]) => void;
  /** Store the full id order in the backend (the list's `reorder_*` command). */
  persist: (ids: string[]) => Promise<void>;
  /** What the order is of, for the failure toast: "automation" → "Couldn't save the automation order". */
  thing: string;
}

/**
 * The store half of the one reorder implementation (#7906): every list with a
 * user order (automations, workspaces, schedules) moves an item the same way.
 * The new order shows at once; the full id order is then stored. When storing
 * fails, the old order comes back and a toast says why.
 */
export async function reorderAndPersist<T extends { id: string }>(
  target: ListReorderTarget<T>,
  move: ReorderMove
): Promise<void> {
  const before = [...target.current()];
  const next = applyReorderMove(before, move);
  if (next.every((item, index) => item === before[index])) return;
  target.apply(next);
  try {
    await target.persist(next.map((item) => item.id));
  } catch (err) {
    frontendLog("app_store", `Failed to store the ${target.thing} order: ${errorMessage(err)}`);
    target.apply(before);
    toast.failure({ title: `Couldn't save the ${target.thing} order`, reason: err });
  }
}

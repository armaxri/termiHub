import { useCallback, useMemo } from "react";
import { bulkCountFor, bulkTargets } from "@/components/Sidebar/connectionSelection";
import type { FlatListSelection } from "./useFlatRovingNav";
import { useTreeSelection, type TreeSelectionResult } from "./useTreeSelection";

/** What {@link useListSelection} returns. */
export interface ListSelection<T> {
  /** The selection itself, the one the Connections tree keeps (#6838). */
  selection: TreeSelectionResult;
  /** For `useFlatRovingNav`'s `actions.select`: the keys and clicks. */
  select: FlatListSelection<T>;
  /** The selection's size, for the selection count line (shown above one). */
  count: number;
  /** The ids a menu action on `id` acts on: the selection when `id` is in it, else `id`. */
  targetsFor: (id: string) => string[];
  /** The size of the multi-selection `id` is in, 0 when it is in none. */
  bulkCountOf: (id: string) => number;
}

/**
 * The multi-selection of a foldered sidebar list (#9685): Automations,
 * Workspaces and the like select as Connections does (#6838), with the same
 * `useTreeSelection`, the same keys and clicks (through `useFlatRovingNav`)
 * and the same rule for what a bulk menu entry acts on.
 *
 * @param nodes - The list's rows in display order, folders included.
 * @param idOf - The id a row joins a selection by; `null` for a row that
 *   cannot (a folder). Pass a stable function.
 */
export function useListSelection<T>(
  nodes: readonly T[],
  idOf: (node: T) => string | null
): ListSelection<T> {
  const ids = useMemo(
    () => nodes.flatMap((node) => (idOf(node) === null ? [] : [idOf(node) as string])),
    [nodes, idOf]
  );
  const selection = useTreeSelection(ids);
  const { selectedIds } = selection;
  const select = useMemo(() => ({ selection, idOf }), [selection, idOf]);
  const targetsFor = useCallback(
    (id: string) => bulkTargets(selectedIds, ids, id),
    [selectedIds, ids]
  );
  const bulkCountOf = useCallback((id: string) => bulkCountFor(selectedIds, id), [selectedIds]);
  return { selection, select, count: selectedIds.size, targetsFor, bulkCountOf };
}

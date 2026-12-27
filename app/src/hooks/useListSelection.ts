import { useCallback, useMemo, useRef } from "react";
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
 * `selection`, kept within one group (#9698): a row of another group starts a
 * new selection, and Ctrl/Cmd+A selects the selection's group. The groups
 * stand one after the other, so a range between two rows of one group stays
 * in it.
 */
function useGroupedSelection(
  selection: TreeSelectionResult,
  ids: readonly string[],
  groupOf: ((id: string) => string) | undefined
): TreeSelectionResult {
  // The group of the selection and its anchor; `null` once it is cleared.
  const groupRef = useRef<string | null>(null);
  return useMemo(() => {
    if (!groupOf) return selection;
    const sameGroup = (id: string) => groupRef.current === null || groupRef.current === groupOf(id);
    const selectSingle = (id: string) => {
      groupRef.current = groupOf(id);
      selection.selectSingle(id);
    };
    const toggleItem = (id: string) => {
      if (!sameGroup(id)) return selectSingle(id);
      groupRef.current = groupOf(id);
      selection.toggleItem(id);
    };
    const extendTo = (id: string, fromId?: string | null) => {
      if (!sameGroup(id) || (fromId && groupOf(fromId) !== groupOf(id))) return selectSingle(id);
      groupRef.current = groupOf(id);
      selection.extendTo(id, fromId);
    };
    return {
      ...selection,
      selectSingle,
      toggleItem,
      extendTo,
      clearSelection: () => {
        groupRef.current = null;
        selection.clearSelection();
      },
      selectAll: () => {
        const group = groupRef.current ?? (ids[0] === undefined ? null : groupOf(ids[0]));
        if (group === null) return;
        groupRef.current = group;
        selection.selectMany(ids.filter((id) => groupOf(id) === group));
      },
      handleItemClick: (id: string, event: React.MouseEvent) => {
        if (event.ctrlKey || event.metaKey) toggleItem(id);
        else if (event.shiftKey && sameGroup(id)) selection.handleItemClick(id, event);
        else selectSingle(id);
      },
    };
  }, [selection, ids, groupOf]);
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
 * @param groupOf - For a list of groups (Services' tunnels and file servers,
 *   #9698): the group of an id. A selection then stays within one group.
 *   Pass a stable function.
 */
export function useListSelection<T>(
  nodes: readonly T[],
  idOf: (node: T) => string | null,
  groupOf?: (id: string) => string
): ListSelection<T> {
  const ids = useMemo(
    () => nodes.flatMap((node) => (idOf(node) === null ? [] : [idOf(node) as string])),
    [nodes, idOf]
  );
  const selection = useGroupedSelection(useTreeSelection(ids), ids, groupOf);
  const { selectedIds } = selection;
  const select = useMemo(() => ({ selection, idOf }), [selection, idOf]);
  const targetsFor = useCallback(
    (id: string) => bulkTargets(selectedIds, ids, id),
    [selectedIds, ids]
  );
  const bulkCountOf = useCallback((id: string) => bulkCountFor(selectedIds, id), [selectedIds]);
  return { selection, select, count: selectedIds.size, targetsFor, bulkCountOf };
}

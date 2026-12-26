import { useCallback, useMemo } from "react";
import type { DragEndEvent } from "@dnd-kit/core";
import { useAppStore } from "@/store/appStore";
import { announceReorder, dropReorderMove, neighbourReorderMove } from "@/hooks/useListReorder";
import type { ServiceKind } from "@/utils/serviceModel";
import type { EntryRow, ServiceRow } from "@/utils/serviceRows";

/** The drag type of a service row, per kind: a row reorders only among its own kind (#9278). */
export const SERVICE_REORDER_TYPE: Record<ServiceKind, string> = {
  tunnel: "service-tunnel",
  fileServer: "service-file-server",
};

/** The kind of a service drag type, else none. */
function kindOfDrag(type: unknown): ServiceKind | undefined {
  if (type === SERVICE_REORDER_TYPE.tunnel) return "tunnel";
  if (type === SERVICE_REORDER_TYPE.fileServer) return "fileServer";
  return undefined;
}

/**
 * Where a service row stands among its siblings (#9278): its kind's group, the
 * offline agent's line it is under, and its folder. A row moves only among the
 * rows of its own place; a chained hop has none, it goes with its parent.
 */
export function serviceSlot(row: EntryRow): string | undefined {
  if (row.entry.parentId !== undefined) return undefined;
  return [row.entry.model.kind, row.inAgent ?? "", row.folderId ?? ""].join("|");
}

/** What {@link useServiceTree} gives the Services list. */
export interface ServiceTree {
  /** Whether a service can move one row up or down among the rows of its place. */
  canMove: (row: EntryRow, delta: -1 | 1) => boolean;
  /** Move a service one row up or down among the rows of its place, and store it. */
  move: (row: EntryRow, delta: -1 | 1) => void;
  /** The drops of the list's drag context (`ReorderList`'s `onDrop`). */
  onDrop: (event: DragEndEvent) => boolean;
}

/**
 * The user's order of the Services list (#9278), the one reorder of every
 * sidebar list: drag, Ctrl/Cmd+Shift+Arrow and Move up / down, within each kind's
 * group, stored through each kind's `reorderAndPersist`. Moves are computed in
 * the kind's full stored order, swapping with the neighbour the user sees.
 */
export function useServiceTree(rows: readonly ServiceRow[]): ServiceTree {
  const tunnels = useAppStore((s) => s.tunnels);
  const servers = useAppStore((s) => s.embeddedServers);
  const reorderTunnels = useAppStore((s) => s.reorderTunnels);
  const reorderServers = useAppStore((s) => s.reorderEmbeddedServers);

  const allOf = useCallback(
    (kind: ServiceKind): readonly { id: string; name: string }[] =>
      kind === "tunnel" ? tunnels : servers,
    [tunnels, servers]
  );
  const reorderOf = useCallback(
    (kind: ServiceKind) => (kind === "tunnel" ? reorderTunnels : reorderServers),
    [reorderTunnels, reorderServers]
  );

  /** The service rows by their place, in the order they show. */
  const bySlot = useMemo(() => {
    const map = new Map<string, EntryRow[]>();
    for (const row of rows) {
      if (row.type !== "service") continue;
      const slot = serviceSlot(row);
      if (slot === undefined) continue;
      map.set(slot, [...(map.get(slot) ?? []), row]);
    }
    return map;
  }, [rows]);

  const siblingsOf = useCallback(
    (row: EntryRow) => {
      const slot = serviceSlot(row);
      const siblings = slot === undefined ? [] : (bySlot.get(slot) ?? []);
      return siblings.map(({ entry }) => ({ id: entry.model.id, name: entry.model.name }));
    },
    [bySlot]
  );

  const canMove = useCallback(
    (row: EntryRow, delta: -1 | 1) =>
      neighbourReorderMove(
        row.entry.model.id,
        delta,
        siblingsOf(row),
        allOf(row.entry.model.kind)
      ) !== null,
    [siblingsOf, allOf]
  );
  const move = useCallback(
    (row: EntryRow, delta: -1 | 1) => {
      const { id, kind, name } = row.entry.model;
      const siblings = siblingsOf(row);
      const move = neighbourReorderMove(id, delta, siblings, allOf(kind));
      if (!move) return;
      void reorderOf(kind)(move.oldIndex, move.newIndex);
      const position = siblings.findIndex((item) => item.id === id) + delta;
      announceReorder(name, position + 1, siblings.length);
    },
    [siblingsOf, allOf, reorderOf]
  );

  const onDrop = useCallback(
    (event: DragEndEvent): boolean => {
      const { active, over } = event;
      if (!over) return false;
      const activeData = active.data.current ?? {};
      const overData = over.data.current ?? {};
      const kind = kindOfDrag(activeData.type);
      if (kind === undefined) return false;
      // Only among the rows of its own place: another kind, agent or folder is no move.
      if (kindOfDrag(overData.type) !== kind || overData.slot !== activeData.slot) return true;
      const all = allOf(kind);
      const move = dropReorderMove(all, String(active.id), String(over.id));
      if (!move) return true;
      void reorderOf(kind)(move.oldIndex, move.newIndex);
      const siblings = bySlot.get(String(activeData.slot)) ?? [];
      const position = siblings.findIndex((row) => row.entry.model.id === String(over.id));
      const name = all[move.oldIndex]?.name ?? String(active.id);
      announceReorder(name, position + 1, siblings.length);
      return true;
    },
    [allOf, reorderOf, bySlot]
  );

  return { canMove, move, onDrop };
}

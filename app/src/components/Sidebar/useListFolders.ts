import { useCallback, useMemo } from "react";
import type React from "react";
import type { DragEndEvent } from "@dnd-kit/core";
import type { FolderMoveActions } from "@/components/Sidebar/FolderMoveMenuItems";
import { folderDeleteDetails } from "@/components/Sidebar/folderDeleteMessage";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import type { FolderListActions } from "@/store/folderListActions";
import type { ListFolder } from "@/types/generated/ListFolder";
import { folderMoveTargets, type FolderMoveTarget } from "@/utils/connectionKeyboardMove";
import type { DeleteFocus } from "@/utils/deleteFocus";
import {
  folderDropRefusal,
  folderMoveTargetsFor,
  folderNeighbourPlacement,
  folderSubtreeIds,
  resolveFolderDrop,
} from "@/utils/folderMove";
import type { FolderedItem } from "@/utils/folderTree";
import { withoutHiddenFolders } from "@/utils/folderTree";
import type { HiddenSet } from "@/utils/undoableDelete";

/** One group of a foldered list: its stored folders, items and folder actions. */
export interface ListFolderGroup {
  /** Its folders as stored, in sibling order. */
  folders: readonly ListFolder[];
  /** Its items, for what a folder's delete confirm says it holds. */
  items: readonly FolderedItem[];
  /** Its folder actions (create, rename, sort, store). Pass a stable object. */
  actions: FolderListActions<ListFolder>;
  /** What its items are, for the delete confirm: "tunnel", "monitor". */
  noun: string;
  /** The drag type of its item rows: one dropped on its folder goes in. */
  itemDragType: string;
}

/** What {@link useListFolders} needs. */
export interface ListFoldersSpec<G extends string> {
  /** The groups in their fixed order; a list without groups has one. Pass a constant. */
  order: readonly G[];
  /** Each group's folders, items and actions. Pass a memoized object. */
  groups: Record<G, ListFolderGroup>;
  /** The folders whose delete waits for its Undo. */
  hiddenSet: HiddenSet;
  /** The drop type of the list's folder rows (their data: `{ kind, folderId }`). */
  folderDropType: string;
  /** The drag type of the list's folder rows (their data: `{ kind, folderId }`). */
  folderDragType: string;
  /** A search or chip shows what was asked for open: nothing to toggle. */
  searching: boolean;
}

/** A value per group. */
type PerGroup<G extends string, T> = Record<G, T>;

/** What {@link useListFolders} gives a foldered list. */
export interface ListFolders<G extends string> {
  /** Each group's folders as they show (a folder whose delete waits for Undo is gone). */
  folders: PerGroup<G, readonly ListFolder[]>;
  /** The folders whose delete waits for its Undo. */
  hidden: ReadonlySet<string>;
  /** Each group's folders by path: an item row's Move to folder targets. */
  targets: PerGroup<G, FolderMoveTarget[]>;
  /** Each group's folder moves (drag, menu, keys). */
  moves: PerGroup<G, FolderMoveActions>;
  /** Each group's folder actions (create, rename, sort, store). */
  actions: PerGroup<G, FolderListActions<ListFolder>>;
  /** Open or close a folder; `subtree` (Alt+click) sets every folder below it the same way. */
  toggle: (group: G, folderId: string, subtree?: boolean) => void;
  /** Collapse all / Expand all, in every group. */
  setAllExpanded: (expanded: boolean) => void;
  /** Sort the top of every group by name. */
  sortTopByName: () => void;
  /**
   * Ask to delete a folder: the shared confirm, then the Undo window. `focus`
   * (from `captureDeleteFocus`) moves focus on, and back after Undo (#9734).
   */
  requestDelete: (group: G, folderId: string, focus?: DeleteFocus) => void;
  /** The delete confirm, to render. */
  deleteDialog: React.ReactNode;
  /** The folder drops of the list's drag context; `false` for a plain reorder. */
  onDrop: (event: DragEndEvent) => boolean;
}

/** `fn` applied to each group. */
function perGroup<G extends string, T>(order: readonly G[], fn: (group: G) => T): PerGroup<G, T> {
  return Object.fromEntries(order.map((group) => [group, fn(group)])) as PerGroup<G, T>;
}

/**
 * The folders of a foldered sidebar list (#9278, #9935): the one folder tree's
 * folders, moves, toggles, delete with Undo and drops, for each group of the
 * list. Services has a group per kind; Monitors has one. An item goes into a
 * folder of its own group only. An item row's drag data says where it stands:
 * `{ slot, folderId, inAgent }`; without a `slot` (a chained hop) or in an
 * offline agent's section it goes into no folder.
 */
export function useListFolders<G extends string>({
  order,
  groups,
  hiddenSet,
  folderDropType,
  folderDragType,
  searching,
}: ListFoldersSpec<G>): ListFolders<G> {
  const hiddenIds = hiddenSet((s) => s.ids);
  const hidden = useMemo(() => new Set(hiddenIds), [hiddenIds]);
  const folders = useMemo(
    () =>
      perGroup(order, (group) => withoutHiddenFolders(groups[group].folders, [], hidden).folders),
    [order, groups, hidden]
  );
  const actions = useMemo(() => perGroup(order, (group) => groups[group].actions), [order, groups]);
  const targets = useMemo(
    () => perGroup(order, (group) => folderMoveTargets([...folders[group]])),
    [order, folders]
  );
  const moves = useMemo(
    () =>
      perGroup(order, (group): FolderMoveActions => {
        const list = [...folders[group]];
        const moveFolder = actions[group].move;
        return {
          targetsFor: (folderId) => folderMoveTargetsFor(list, folderId),
          canMoveBy: (folderId, delta) => folderNeighbourPlacement(list, folderId, delta) !== null,
          moveBy: (folderId, delta) => {
            const placement = folderNeighbourPlacement(list, folderId, delta);
            if (placement) moveFolder(folderId, placement.parentId, placement.index);
          },
          moveTo: (folderId, parentId) => moveFolder(folderId, parentId, null),
          subtreeIds: (folderId) => folderSubtreeIds(list, folderId),
          dropRefusal: (folderId, overId) =>
            folderDropRefusal(list, folderId, { id: overId, type: "folder" }),
        };
      }),
    [order, folders, actions]
  );

  const toggle = useCallback(
    (group: G, folderId: string, subtree = false) => {
      // A search shows its matches open whatever is stored: nothing to toggle.
      if (searching) return;
      const list = [...folders[group]];
      const folder = list.find((f) => f.id === folderId);
      if (!folder) return;
      if (subtree)
        actions[group].setExpanded([...folderSubtreeIds(list, folderId)], !folder.isExpanded);
      else actions[group].toggle(folderId);
    },
    [searching, folders, actions]
  );
  const setAllExpanded = useCallback(
    (expanded: boolean) => {
      for (const group of order) {
        if (folders[group].length > 0)
          actions[group].setExpanded(
            folders[group].map((f) => f.id),
            expanded
          );
      }
    },
    [order, folders, actions]
  );
  const sortTopByName = useCallback(() => {
    for (const group of order) actions[group].sortByName(null);
  }, [order, actions]);

  const folderDelete = useUndoableDelete<{ group: G; id: string }>({
    entity: "folder",
    describe: ({ group, id }) => ({
      name: folders[group].find((f) => f.id === id)?.name ?? "",
      details: [folderDeleteDetails(folders[group], groups[group].items, id, groups[group].noun)],
    }),
    removal: {
      hidden: hiddenSet,
      id: ({ id }) => id,
      commit: ({ group, id }) => actions[group].remove(id),
      toastTestId: "folder-delete-undo-toast",
    },
  });
  const requestFolderDelete = folderDelete.request;
  const requestDelete = useCallback(
    (group: G, id: string, focus?: DeleteFocus) => requestFolderDelete({ group, id }, focus),
    [requestFolderDelete]
  );

  const onDrop = useCallback(
    (event: DragEndEvent): boolean => {
      const { active, over } = event;
      if (!over) return false;
      const activeData = active.data.current ?? {};
      const overData = over.data.current ?? {};
      if (activeData.type === folderDragType) {
        const group = activeData.kind as G;
        const folderId = String(activeData.folderId);
        // A folder nests only in a folder of its own group.
        if (overData.type !== folderDropType || overData.kind !== group) return true;
        const list = [...folders[group]];
        const placement = resolveFolderDrop(list, folderId, {
          id: String(overData.folderId),
          type: "folder",
        });
        if (placement) actions[group].move(folderId, placement.parentId, placement.index);
        return true;
      }
      const group = order.find((g) => groups[g].itemDragType === activeData.type);
      // A hop goes with its parent; an offline agent's item stays under its line.
      if (group === undefined || activeData.slot === undefined || activeData.inAgent) return false;
      const from = (activeData.folderId as string | null | undefined) ?? null;
      let to: string | null | undefined;
      if (overData.type === folderDropType && overData.kind === group)
        to = String(overData.folderId);
      else if (overData.type === activeData.type && !overData.inAgent) {
        // On a row of another folder it goes into that folder; in its own, it reorders.
        const overFolder = (overData.folderId as string | null | undefined) ?? null;
        if (overFolder === from) return false;
        to = overFolder;
      }
      if (to === undefined) return false;
      actions[group].moveItemsToFolder([String(active.id)], to);
      return true;
    },
    [order, groups, folders, actions, folderDragType, folderDropType]
  );

  return {
    folders,
    hidden,
    targets,
    moves,
    actions,
    toggle,
    setAllExpanded,
    sortTopByName,
    requestDelete,
    deleteDialog: folderDelete.dialog,
    onDrop,
  };
}

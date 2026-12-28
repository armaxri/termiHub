import { useCallback, useMemo } from "react";
import type React from "react";
import type { DragEndEvent } from "@dnd-kit/core";
import type { FolderMoveActions } from "@/components/Sidebar/FolderMoveMenuItems";
import { folderDeleteDetails } from "@/components/Sidebar/folderDeleteMessage";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { t, tf } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import type { FolderListActions } from "@/store/folderListActions";
import { hiddenServiceFolders } from "@/store/hiddenWhileDeleting";
import type { ListFolder } from "@/types/generated/ListFolder";
import { folderMoveTargets, type FolderMoveTarget } from "@/utils/connectionKeyboardMove";
import {
  folderDropRefusal,
  folderMoveTargetsFor,
  folderNeighbourPlacement,
  folderSubtreeIds,
  resolveFolderDrop,
} from "@/utils/folderMove";
import { withoutHiddenFolders } from "@/utils/folderTree";
import type { ServiceKind } from "@/utils/serviceModel";
import { SERVICE_GROUPS } from "@/utils/serviceRows";
import { SERVICE_REORDER_TYPE } from "./useServiceTree";
import type { DeleteFocus } from "@/utils/deleteFocus";

/** The drop type of a Services folder row: a service of its kind dropped there goes in (#9278). */
export const SERVICE_FOLDER_DROP_TYPE = "service-folder";
/** The drag type of a Services folder row (#9278). */
export const SERVICE_FOLDER_DRAG_TYPE = "service-folder-drag";

/** A folder's id in the drag context: the two groups' folders never share one. */
export function serviceFolderDndId(kind: ServiceKind, folderId: string): string {
  return `${kind}:${folderId}`;
}

/** What a closed folder says it holds: "1 tunnel", "3 file servers". */
export function serviceFolderCountLabel(kind: ServiceKind): (count: number) => string {
  return (count) =>
    count === 1
      ? t(
          kind === "tunnel"
            ? "service.folder.count.tunnel.one"
            : "service.folder.count.fileServer.one"
        )
      : tf(
          kind === "tunnel"
            ? "service.folder.count.tunnel.other"
            : "service.folder.count.fileServer.other",
          { count }
        );
}

const NO_FOLDERS: readonly ListFolder[] = [];

/** A group's folder actions, read from the store when used. */
function storeActions(kind: ServiceKind): FolderListActions<ListFolder> {
  const of = () => {
    const state = useAppStore.getState();
    return kind === "tunnel" ? state.tunnelFolderActions : state.embeddedServerFolderActions;
  };
  return {
    add: (name, parentId) => of().add(name, parentId),
    update: (folder) => of().update(folder),
    toggle: (folderId) => of().toggle(folderId),
    setExpanded: (folderIds, expanded) => of().setExpanded(folderIds, expanded),
    move: (folderId, parentId, index) => of().move(folderId, parentId, index),
    sortByName: (parentId) => of().sortByName(parentId),
    moveItemsToFolder: (ids, folderId) => of().moveItemsToFolder(ids, folderId),
    remove: (folderId) => of().remove(folderId),
  };
}

/** A value per group. */
type PerKind<T> = Record<ServiceKind, T>;

/** What {@link useServiceFolders} gives the Services list. */
export interface ServiceFolders {
  /** Each group's folders as they show (a folder whose delete waits for Undo is gone). */
  folders: PerKind<readonly ListFolder[]>;
  /** The folders whose delete waits for its Undo. */
  hidden: ReadonlySet<string>;
  /** Each group's folders by path: a service row's Move to folder targets. */
  targets: PerKind<FolderMoveTarget[]>;
  /** Each group's folder moves (drag, menu, keys). */
  moves: PerKind<FolderMoveActions>;
  /** Each group's folder actions (create, rename, sort, store). */
  actions: PerKind<FolderListActions<ListFolder>>;
  /** Open or close a folder; `subtree` (Alt+click) sets every folder below it the same way. */
  toggle: (kind: ServiceKind, folderId: string, subtree?: boolean) => void;
  /** Collapse all / Expand all, in both groups. */
  setAllExpanded: (expanded: boolean) => void;
  /** Sort the top of both groups by name. */
  sortTopByName: () => void;
  /** Ask to delete a folder: the shared confirm, then the Undo window. */
  /** `focus` (from `captureDeleteFocus`) moves focus on, and back after Undo (#9734). */
  requestDelete: (kind: ServiceKind, folderId: string, focus?: DeleteFocus) => void;
  /** The delete confirm, to render. */
  deleteDialog: React.ReactNode;
  /** The folder drops of the list's drag context; `false` for a plain reorder. */
  onDrop: (event: DragEndEvent) => boolean;
}

/**
 * The folders of the Services list (#9278), the one folder tree's: each kind's
 * group has its own, stored with its services. A service goes into a folder of
 * its own group only, and an offline agent's services stay under its line.
 */
export function useServiceFolders(searching: boolean): ServiceFolders {
  const storedTunnelFolders = useAppStore((s) => s.tunnelFolders) ?? NO_FOLDERS;
  const storedServerFolders = useAppStore((s) => s.embeddedServerFolders) ?? NO_FOLDERS;
  const tunnels = useAppStore((s) => s.tunnels);
  const servers = useAppStore((s) => s.embeddedServers);
  const hiddenIds = hiddenServiceFolders((s) => s.ids);
  const hidden = useMemo(() => new Set(hiddenIds), [hiddenIds]);

  const folders = useMemo<PerKind<readonly ListFolder[]>>(
    () => ({
      tunnel: withoutHiddenFolders(storedTunnelFolders, [], hidden).folders,
      fileServer: withoutHiddenFolders(storedServerFolders, [], hidden).folders,
    }),
    [storedTunnelFolders, storedServerFolders, hidden]
  );
  const actions = useMemo(
    () => ({ tunnel: storeActions("tunnel"), fileServer: storeActions("fileServer") }),
    []
  );
  const targets = useMemo<PerKind<FolderMoveTarget[]>>(
    () => ({
      tunnel: folderMoveTargets([...folders.tunnel]),
      fileServer: folderMoveTargets([...folders.fileServer]),
    }),
    [folders]
  );
  const moves = useMemo<PerKind<FolderMoveActions>>(() => {
    const movesOf = (kind: ServiceKind): FolderMoveActions => {
      const list = [...folders[kind]];
      const moveFolder = actions[kind].move;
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
    };
    return { tunnel: movesOf("tunnel"), fileServer: movesOf("fileServer") };
  }, [folders, actions]);

  const toggle = useCallback(
    (kind: ServiceKind, folderId: string, subtree = false) => {
      // A search shows its matches open whatever is stored: nothing to toggle.
      if (searching) return;
      const list = [...folders[kind]];
      const folder = list.find((f) => f.id === folderId);
      if (!folder) return;
      if (subtree)
        actions[kind].setExpanded([...folderSubtreeIds(list, folderId)], !folder.isExpanded);
      else actions[kind].toggle(folderId);
    },
    [searching, folders, actions]
  );
  const setAllExpanded = useCallback(
    (expanded: boolean) => {
      for (const kind of SERVICE_GROUPS) {
        if (folders[kind].length > 0)
          actions[kind].setExpanded(
            folders[kind].map((f) => f.id),
            expanded
          );
      }
    },
    [folders, actions]
  );
  const sortTopByName = useCallback(() => {
    for (const kind of SERVICE_GROUPS) actions[kind].sortByName(null);
  }, [actions]);

  const folderDelete = useUndoableDelete<{ kind: ServiceKind; id: string }>({
    entity: "folder",
    describe: ({ kind, id }) => ({
      name: folders[kind].find((f) => f.id === id)?.name ?? "",
      details: [
        kind === "tunnel"
          ? folderDeleteDetails(folders.tunnel, tunnels, id, "tunnel")
          : folderDeleteDetails(folders.fileServer, servers, id, "file server"),
      ],
    }),
    removal: {
      hidden: hiddenServiceFolders,
      id: ({ id }) => id,
      commit: ({ kind, id }) => actions[kind].remove(id),
      toastTestId: "folder-delete-undo-toast",
    },
  });
  const requestFolderDelete = folderDelete.request;
  const requestDelete = useCallback(
    (kind: ServiceKind, id: string, focus?: DeleteFocus) =>
      requestFolderDelete({ kind, id }, focus),
    [requestFolderDelete]
  );

  const onDrop = useCallback(
    (event: DragEndEvent): boolean => {
      const { active, over } = event;
      if (!over) return false;
      const activeData = active.data.current ?? {};
      const overData = over.data.current ?? {};
      if (activeData.type === SERVICE_FOLDER_DRAG_TYPE) {
        const kind = activeData.kind as ServiceKind;
        const folderId = String(activeData.folderId);
        // A folder nests only in a folder of its own group.
        if (overData.type !== SERVICE_FOLDER_DROP_TYPE || overData.kind !== kind) return true;
        const list = [...folders[kind]];
        const placement = resolveFolderDrop(list, folderId, {
          id: String(overData.folderId),
          type: "folder",
        });
        if (placement) actions[kind].move(folderId, placement.parentId, placement.index);
        return true;
      }
      const kind = SERVICE_GROUPS.find((k) => SERVICE_REORDER_TYPE[k] === activeData.type);
      // A hop goes with its parent; an offline agent's service stays under its line.
      if (kind === undefined || activeData.slot === undefined || activeData.inAgent) return false;
      const from = (activeData.folderId as string | null | undefined) ?? null;
      let to: string | null | undefined;
      if (overData.type === SERVICE_FOLDER_DROP_TYPE && overData.kind === kind)
        to = String(overData.folderId);
      else if (overData.type === activeData.type && !overData.inAgent) {
        // On a row of another folder it goes into that folder; in its own, it reorders.
        const overFolder = (overData.folderId as string | null | undefined) ?? null;
        if (overFolder === from) return false;
        to = overFolder;
      }
      if (to === undefined) return false;
      actions[kind].moveItemsToFolder([String(active.id)], to);
      return true;
    },
    [folders, actions]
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

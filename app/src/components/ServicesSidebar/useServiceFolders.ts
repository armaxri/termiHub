import { useMemo } from "react";
import {
  useListFolders,
  type ListFolderGroup,
  type ListFolders,
} from "@/components/Sidebar/useListFolders";
import { t, tf } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import type { FolderListActions } from "@/store/folderListActions";
import { hiddenServiceFolders } from "@/store/hiddenWhileDeleting";
import type { ListFolder } from "@/types/generated/ListFolder";
import type { ServiceKind } from "@/utils/serviceModel";
import { SERVICE_GROUPS } from "@/utils/serviceRows";
import { SERVICE_REORDER_TYPE } from "./useServiceTree";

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

/** What {@link useServiceFolders} gives the Services list: the shared list folders per kind. */
export type ServiceFolders = ListFolders<ServiceKind>;

/**
 * The folders of the Services list (#9278), the one folder tree's
 * (`useListFolders`): each kind's group has its own, stored with its
 * services. A service goes into a folder of its own group only, and an
 * offline agent's services stay under its line.
 */
export function useServiceFolders(searching: boolean): ServiceFolders {
  const storedTunnelFolders = useAppStore((s) => s.tunnelFolders) ?? NO_FOLDERS;
  const storedServerFolders = useAppStore((s) => s.embeddedServerFolders) ?? NO_FOLDERS;
  const tunnels = useAppStore((s) => s.tunnels);
  const servers = useAppStore((s) => s.embeddedServers);
  const tunnelActions = useMemo(() => storeActions("tunnel"), []);
  const serverActions = useMemo(() => storeActions("fileServer"), []);
  const groups = useMemo<Record<ServiceKind, ListFolderGroup>>(
    () => ({
      tunnel: {
        folders: storedTunnelFolders,
        items: tunnels,
        actions: tunnelActions,
        noun: "tunnel",
        itemDragType: SERVICE_REORDER_TYPE.tunnel,
      },
      fileServer: {
        folders: storedServerFolders,
        items: servers,
        actions: serverActions,
        noun: "file server",
        itemDragType: SERVICE_REORDER_TYPE.fileServer,
      },
    }),
    [storedTunnelFolders, storedServerFolders, tunnels, servers, tunnelActions, serverActions]
  );
  return useListFolders({
    order: SERVICE_GROUPS,
    groups,
    hiddenSet: hiddenServiceFolders,
    folderDropType: SERVICE_FOLDER_DROP_TYPE,
    folderDragType: SERVICE_FOLDER_DRAG_TYPE,
    searching,
  });
}

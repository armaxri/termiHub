import { useCallback, useMemo } from "react";
import type { DragEndEvent } from "@dnd-kit/core";
import type { FolderMoveActions } from "@/components/Sidebar/FolderMoveMenuItems";
import { folderDeleteDetails } from "@/components/Sidebar/folderDeleteMessage";
import { announceReorder, neighbourReorderMove } from "@/hooks/useListReorder";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { useAppStore } from "@/store/appStore";
import { hiddenWorkspaceFolders } from "@/store/hiddenWhileDeleting";
import type { ListFolder } from "@/types/generated/ListFolder";
import type { WorkspaceSummary } from "@/types/workspace";
import { folderMoveTargets, type FolderMoveTarget } from "@/utils/connectionKeyboardMove";
import {
  folderDropRefusal,
  folderMoveTargetsFor,
  folderNeighbourPlacement,
  folderSubtreeIds,
  resolveFolderDrop,
} from "@/utils/folderMove";
import {
  filterFolderTree,
  flattenFolderTree,
  withoutHiddenFolders,
  type FolderTreeFilter,
  type FolderTreeNode,
} from "@/utils/folderTree";
import { textFieldsMatchQuery } from "@/utils/searchMatching";
import type { DeleteFocus } from "@/utils/deleteFocus";

/** The drag type of a workspace row (#7906). */
export const WORKSPACE_REORDER_TYPE = "workspace";
/** The drop type of a workspace folder row: a workspace dropped there goes in (#9419). */
export const WORKSPACE_FOLDER_DROP_TYPE = "workspace-folder";
/** The drag type of a workspace folder row (#9419). */
export const WORKSPACE_FOLDER_DRAG_TYPE = "workspace-folder-drag";
/** The drop type of the list's own space: what is dropped there goes to the top level. */
export const WORKSPACE_ROOT_DROP_TYPE = "workspace-root";
/** The drop id of the list's own space. */
export const WORKSPACE_ROOT_DROP_ID = "workspace-root";

const NO_FOLDERS: readonly ListFolder[] = [];

/** One rendered row of the Workspaces tree. */
export type WorkspaceTreeNode = FolderTreeNode<WorkspaceSummary>;

/** What the search looks at in a workspace (#8161): its name and description. */
export function workspaceSearchFields(workspace: WorkspaceSummary): string[] {
  return [workspace.name, workspace.description ?? ""];
}

/** Whether a workspace matches the (normalized) search by name or description. */
function workspaceMatches(workspace: WorkspaceSummary, query: string): boolean {
  return textFieldsMatchQuery(workspaceSearchFields(workspace), query);
}

/**
 * The folder ids above a workspace, its own folder included (#9419): the
 * folders that show the shared "contains the active workspace" cue while
 * closed. Empty at the top level; a looping parent chain stops.
 */
export function workspaceAncestorFolderIds(
  folders: readonly ListFolder[],
  folderId: string | null | undefined
): Set<string> {
  const ids = new Set<string>();
  const parentOf = new Map(folders.map((f) => [f.id, f.parentId]));
  let current = folderId ?? null;
  while (current !== null && parentOf.has(current) && !ids.has(current)) {
    ids.add(current);
    current = parentOf.get(current) ?? null;
  }
  return ids;
}

/** What {@link useWorkspaceTree} gives the Workspaces list. */
export interface WorkspaceTree {
  /** The folders as they show (a folder whose delete waits for Undo is gone). */
  folders: readonly ListFolder[];
  /** The workspaces with the folder each shows in. */
  workspaces: readonly WorkspaceSummary[];
  /** The search, or `null` without one. */
  filter: FolderTreeFilter | null;
  /** The rows, in order. */
  nodes: WorkspaceTreeNode[];
  /** Every folder by its path: the row menu's Move to folder targets. */
  folderTargets: FolderMoveTarget[];
  /** The folder rows' moves (drag, menu, keys). */
  folderMoves: FolderMoveActions;
  /** Whether a workspace can move one row up or down among its folder's rows. */
  canMoveItem: (id: string, delta: -1 | 1) => boolean;
  /** Move a workspace one row up or down among its folder's rows, and store the order. */
  moveItem: (id: string, delta: -1 | 1) => void;
  /** Open or close a folder; `subtree` (Alt+click) sets every folder below it the same way. */
  toggle: (folderId: string, subtree?: boolean) => void;
  /** Collapse all / Expand all. */
  setAllExpanded: (expanded: boolean) => void;
  /** Ask to delete a folder: the shared confirm, then the Undo window. */
  /** `focus` (from `captureDeleteFocus`) moves focus on, and back after Undo (#9734). */
  requestFolderDelete: (folderId: string, focus?: DeleteFocus) => void;
  /** The folder delete confirm, to render. */
  folderDeleteDialog: React.ReactNode;
  /** The folder drops of the list's drag context (`ReorderList`'s `onDrop`). */
  onDrop: (event: DragEndEvent) => boolean;
}

/**
 * The Workspaces list as a folder tree (#9419): the one folder tree's rows,
 * search, moves and folder delete over the workspace folders, as Automations
 * and Services have them. A workspace reorders among the rows of its own
 * folder; a row or folder dropped on a folder goes into it, and onto the
 * list's own space to the top level.
 */
export function useWorkspaceTree(
  visibleWorkspaces: readonly WorkspaceSummary[],
  query: string
): WorkspaceTree {
  const storedFolders = useAppStore((s) => s.workspaceFolders) ?? NO_FOLDERS;
  const allWorkspaces = useAppStore((s) => s.workspaces);
  const reorderWorkspaces = useAppStore((s) => s.reorderWorkspaces);
  const actions = useAppStore((s) => s.workspaceFolderActions);
  const hiddenIds = hiddenWorkspaceFolders((s) => s.ids);

  const view = useMemo(
    () => withoutHiddenFolders(storedFolders, visibleWorkspaces, new Set(hiddenIds)),
    [storedFolders, visibleWorkspaces, hiddenIds]
  );
  const { folders, items: workspaces } = view;
  const filter = useMemo(
    () => filterFolderTree(query, folders, workspaces, workspaceMatches),
    [query, folders, workspaces]
  );
  const nodes = useMemo(
    () => flattenFolderTree(folders, workspaces, filter),
    [folders, workspaces, filter]
  );
  const folderTargets = useMemo(() => folderMoveTargets([...folders]), [folders]);

  const folderMoves = useMemo<FolderMoveActions>(() => {
    const list = [...folders];
    return {
      targetsFor: (folderId) => folderMoveTargetsFor(list, folderId),
      canMoveBy: (folderId, delta) => folderNeighbourPlacement(list, folderId, delta) !== null,
      moveBy: (folderId, delta) => {
        const placement = folderNeighbourPlacement(list, folderId, delta);
        if (placement) actions.move(folderId, placement.parentId, placement.index);
      },
      moveTo: (folderId, parentId) => actions.move(folderId, parentId, null),
      subtreeIds: (folderId) => folderSubtreeIds(list, folderId),
      dropRefusal: (folderId, overId) =>
        folderDropRefusal(list, folderId, { id: overId, type: "folder" }),
    };
  }, [folders, actions]);

  /** The rows shown beside a workspace in its folder, in order. */
  const siblingsOf = useCallback(
    (id: string) => {
      const parentId = nodes.find((n) => n.id === id && n.kind === "item")?.parentId;
      if (parentId === undefined) return [];
      return nodes
        .filter((n) => n.kind === "item" && n.parentId === parentId)
        .map((n) => n.item as WorkspaceSummary);
    },
    [nodes]
  );
  const canMoveItem = useCallback(
    (id: string, delta: -1 | 1) =>
      neighbourReorderMove(id, delta, siblingsOf(id), allWorkspaces) !== null,
    [siblingsOf, allWorkspaces]
  );
  const moveItem = useCallback(
    (id: string, delta: -1 | 1) => {
      const siblings = siblingsOf(id);
      const move = neighbourReorderMove(id, delta, siblings, allWorkspaces);
      if (!move) return;
      void reorderWorkspaces(move.oldIndex, move.newIndex);
      const position = siblings.findIndex((w) => w.id === id) + delta;
      announceReorder(allWorkspaces[move.oldIndex].name, position + 1, siblings.length);
    },
    [siblingsOf, allWorkspaces, reorderWorkspaces]
  );

  const toggle = useCallback(
    (folderId: string, subtree = false) => {
      // A search shows its matches open whatever is stored: nothing to toggle.
      if (filter) return;
      const folder = folders.find((f) => f.id === folderId);
      if (!folder) return;
      if (subtree)
        actions.setExpanded([...folderSubtreeIds([...folders], folderId)], !folder.isExpanded);
      else actions.toggle(folderId);
    },
    [filter, folders, actions]
  );
  const setAllExpanded = useCallback(
    (expanded: boolean) =>
      actions.setExpanded(
        folders.map((f) => f.id),
        expanded
      ),
    [folders, actions]
  );

  // A folder is deleted as a connection folder is: the shared confirm naming
  // what moves up, hidden at once, stored once its Undo has passed.
  const folderDelete = useUndoableDelete<{ id: string }>({
    entity: "folder",
    describe: ({ id }) => ({
      name: folders.find((f) => f.id === id)?.name ?? "",
      details: [folderDeleteDetails([...folders], workspaces, id, "workspace")],
    }),
    removal: {
      hidden: hiddenWorkspaceFolders,
      id: ({ id }) => id,
      commit: ({ id }) => actions.remove(id),
      toastTestId: "folder-delete-undo-toast",
    },
  });
  const requestDelete = folderDelete.request;
  const requestFolderDelete = useCallback(
    (id: string, focus?: DeleteFocus) => requestDelete({ id }, focus),
    [requestDelete]
  );

  const onDrop = useCallback(
    (event: DragEndEvent): boolean => {
      const { active, over } = event;
      if (!over) return false;
      const activeData = active.data.current ?? {};
      const overData = over.data.current ?? {};
      const overId = String(over.id);
      if (activeData.type === WORKSPACE_FOLDER_DRAG_TYPE) {
        const folderId = String(activeData.folderId);
        const target =
          overData.type === WORKSPACE_ROOT_DROP_TYPE
            ? { id: "root" }
            : overData.type === WORKSPACE_FOLDER_DROP_TYPE
              ? { id: overId, type: "folder" }
              : null;
        const placement = target ? resolveFolderDrop([...folders], folderId, target) : null;
        if (placement) actions.move(folderId, placement.parentId, placement.index);
        return true;
      }
      if (activeData.type !== WORKSPACE_REORDER_TYPE) return false;
      const from = (activeData.folderId as string | null | undefined) ?? null;
      let to: string | null | undefined;
      if (overData.type === WORKSPACE_FOLDER_DROP_TYPE) to = overId;
      else if (overData.type === WORKSPACE_ROOT_DROP_TYPE) to = null;
      else if (overData.type === WORKSPACE_REORDER_TYPE) {
        // On a row of another folder it goes into that folder; in its own, it reorders.
        const overFolder = (overData.folderId as string | null | undefined) ?? null;
        if (overFolder === from) return false;
        to = overFolder;
      }
      if (to === undefined) return false;
      if (to !== from) actions.moveItemsToFolder([String(active.id)], to);
      return true;
    },
    [folders, actions]
  );

  return {
    folders,
    workspaces,
    filter,
    nodes,
    folderTargets,
    folderMoves,
    canMoveItem,
    moveItem,
    toggle,
    setAllExpanded,
    requestFolderDelete,
    folderDeleteDialog: folderDelete.dialog,
    onDrop,
  };
}

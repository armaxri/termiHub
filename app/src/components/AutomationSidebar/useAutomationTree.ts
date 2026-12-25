import { useCallback, useMemo } from "react";
import type { DragEndEvent } from "@dnd-kit/core";
import { useAppStore } from "@/store/appStore";
import { hiddenAutomationFolders } from "@/store/hiddenWhileDeleting";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationFolder } from "@/types/generated/AutomationFolder";
import type { FolderMoveActions } from "@/components/Sidebar/FolderMoveMenuItems";
import { announceReorder, neighbourReorderMove } from "@/hooks/useListReorder";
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

/** The drag type of an automation row (#7906). */
export const AUTOMATION_REORDER_TYPE = "automation";
/** The drop type of an automation folder row: a row dropped there goes in (#7907). */
export const AUTOMATION_FOLDER_DROP_TYPE = "automation-folder";
/** The drag type of an automation folder row (#7907). */
export const AUTOMATION_FOLDER_DRAG_TYPE = "automation-folder-drag";
/** The drop type of the list's own space: what is dropped there goes to the top level. */
export const AUTOMATION_ROOT_DROP_TYPE = "automation-root";
/** The drop id of the list's own space. */
export const AUTOMATION_ROOT_DROP_ID = "automation-root";

/** One rendered row of the Automations tree. */
export type AutomationTreeNode = FolderTreeNode<Automation>;

/** What the search looks at in an automation (#8570): its name first, its description and tags. */
export function automationSearchFields(automation: Automation): string[] {
  return [automation.name, automation.description ?? "", ...automation.tags];
}

/** Whether an automation matches the (normalized) search by name, description or tag. */
function automationMatches(automation: Automation, query: string): boolean {
  return textFieldsMatchQuery(automationSearchFields(automation), query);
}

/** What {@link useAutomationTree} gives the Automations list. */
export interface AutomationTree {
  /** The folders as they show (a folder whose delete waits for Undo is gone). */
  folders: readonly AutomationFolder[];
  /** The automations with the folder each shows in. */
  automations: readonly Automation[];
  /** The search, or `null` without one. */
  filter: FolderTreeFilter | null;
  /** The rows, in order. */
  nodes: AutomationTreeNode[];
  /** Every folder by its path: the row menu's Move to folder targets. */
  folderTargets: FolderMoveTarget[];
  /** The folder rows' moves (drag, menu, keys). */
  folderMoves: FolderMoveActions;
  /** Whether an automation can move one row up or down among its folder's rows. */
  canMoveItem: (id: string, delta: -1 | 1) => boolean;
  /** Move an automation one row up or down among its folder's rows, and store the order. */
  moveItem: (id: string, delta: -1 | 1) => void;
  /** Open or close a folder; `subtree` (Alt+click) sets every folder below it the same way. */
  toggle: (folderId: string, subtree?: boolean) => void;
  /** Collapse all / Expand all. */
  setAllExpanded: (expanded: boolean) => void;
  /** The folder drops of the list's drag context (`ReorderList`'s `onDrop`). */
  onDrop: (event: DragEndEvent) => boolean;
}

/**
 * The Automations list as a folder tree (#7907): the one folder tree's rows,
 * search and moves over the automation folders. Items reorder among the rows
 * of their own folder; a row or folder dropped on a folder goes into it, and
 * onto the list's own space to the top level.
 */
export function useAutomationTree(
  visibleAutomations: readonly Automation[],
  query: string
): AutomationTree {
  const storedFolders = useAppStore((s) => s.automationFolders);
  const allAutomations = useAppStore((s) => s.automations);
  const reorderAutomations = useAppStore((s) => s.reorderAutomations);
  const moveToFolder = useAppStore((s) => s.moveAutomationsToFolder);
  const moveFolder = useAppStore((s) => s.moveAutomationFolder);
  const toggleFolder = useAppStore((s) => s.toggleAutomationFolder);
  const setExpanded = useAppStore((s) => s.setAutomationFoldersExpanded);
  const hiddenIds = hiddenAutomationFolders((s) => s.ids);

  const view = useMemo(
    () => withoutHiddenFolders(storedFolders, visibleAutomations, new Set(hiddenIds)),
    [storedFolders, visibleAutomations, hiddenIds]
  );
  const { folders, items: automations } = view;
  const filter = useMemo(
    () => filterFolderTree(query, folders, automations, automationMatches),
    [query, folders, automations]
  );
  const nodes = useMemo(
    () => flattenFolderTree(folders, automations, filter),
    [folders, automations, filter]
  );
  const folderTargets = useMemo(() => folderMoveTargets(folders), [folders]);

  const folderMoves = useMemo<FolderMoveActions>(
    () => ({
      targetsFor: (folderId) => folderMoveTargetsFor(folders, folderId),
      canMoveBy: (folderId, delta) => folderNeighbourPlacement(folders, folderId, delta) !== null,
      moveBy: (folderId, delta) => {
        const placement = folderNeighbourPlacement(folders, folderId, delta);
        if (placement) moveFolder(folderId, placement.parentId, placement.index);
      },
      moveTo: (folderId, parentId) => moveFolder(folderId, parentId, null),
      subtreeIds: (folderId) => folderSubtreeIds(folders, folderId),
      dropRefusal: (folderId, overId) =>
        folderDropRefusal(folders, folderId, { id: overId, type: "folder" }),
    }),
    [folders, moveFolder]
  );

  /** The rows shown beside an automation in its folder, in order. */
  const siblingsOf = useCallback(
    (id: string) => {
      const parentId = nodes.find((n) => n.id === id && n.kind === "item")?.parentId;
      if (parentId === undefined) return [];
      return nodes
        .filter((n) => n.kind === "item" && n.parentId === parentId)
        .map((n) => n.item as Automation);
    },
    [nodes]
  );
  const canMoveItem = useCallback(
    (id: string, delta: -1 | 1) =>
      neighbourReorderMove(id, delta, siblingsOf(id), allAutomations) !== null,
    [siblingsOf, allAutomations]
  );
  const moveItem = useCallback(
    (id: string, delta: -1 | 1) => {
      const siblings = siblingsOf(id);
      const move = neighbourReorderMove(id, delta, siblings, allAutomations);
      if (!move) return;
      void reorderAutomations(move.oldIndex, move.newIndex);
      const position = siblings.findIndex((a) => a.id === id) + delta;
      announceReorder(allAutomations[move.oldIndex].name, position + 1, siblings.length);
    },
    [siblingsOf, allAutomations, reorderAutomations]
  );

  const toggle = useCallback(
    (folderId: string, subtree = false) => {
      // A search shows its matches open whatever is stored: nothing to toggle.
      if (filter) return;
      const folder = folders.find((f) => f.id === folderId);
      if (!folder) return;
      if (subtree) setExpanded([...folderSubtreeIds(folders, folderId)], !folder.isExpanded);
      else toggleFolder(folderId);
    },
    [filter, folders, setExpanded, toggleFolder]
  );
  const setAllExpanded = useCallback(
    (expanded: boolean) =>
      setExpanded(
        folders.map((f) => f.id),
        expanded
      ),
    [folders, setExpanded]
  );

  const onDrop = useCallback(
    (event: DragEndEvent): boolean => {
      const { active, over } = event;
      if (!over) return false;
      const activeData = active.data.current ?? {};
      const overData = over.data.current ?? {};
      const overId = String(over.id);
      if (activeData.type === AUTOMATION_FOLDER_DRAG_TYPE) {
        const folderId = String(activeData.folderId);
        const target =
          overData.type === AUTOMATION_ROOT_DROP_TYPE
            ? { id: "root" }
            : overData.type === AUTOMATION_FOLDER_DROP_TYPE
              ? { id: overId, type: "folder" }
              : null;
        const placement = target ? resolveFolderDrop(folders, folderId, target) : null;
        if (placement) moveFolder(folderId, placement.parentId, placement.index);
        return true;
      }
      if (activeData.type !== AUTOMATION_REORDER_TYPE) return false;
      const id = String(active.id);
      const from = (activeData.folderId as string | null | undefined) ?? null;
      let to: string | null | undefined;
      if (overData.type === AUTOMATION_FOLDER_DROP_TYPE) to = overId;
      else if (overData.type === AUTOMATION_ROOT_DROP_TYPE) to = null;
      else if (overData.type === AUTOMATION_REORDER_TYPE) {
        // On a row of another folder it goes into that folder; in its own, it reorders.
        const overFolder = (overData.folderId as string | null | undefined) ?? null;
        if (overFolder === from) return false;
        to = overFolder;
      }
      if (to === undefined) return false;
      if (to !== from) moveToFolder([id], to);
      return true;
    },
    [folders, moveFolder, moveToFolder]
  );

  return {
    folders,
    automations,
    filter,
    nodes,
    folderTargets,
    folderMoves,
    canMoveItem,
    moveItem,
    toggle,
    setAllExpanded,
    onDrop,
  };
}

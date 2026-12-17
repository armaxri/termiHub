/**
 * The folders of the Automations list (#7907): the store half of the one
 * folder tree. The moves, refusals and sort orders are the connection tree's
 * (`utils/folderMove.ts`, `utils/connectionTreeTools.ts`); only the backend
 * calls are the automations' own. Every change shows at once and is then
 * stored; a store that fails reloads the list from disk and says why.
 */
import { toast } from "@/components/ui";
import {
  deleteAutomationFolder as apiDeleteFolder,
  listAutomationFolders as apiListFolders,
  moveAutomationsToFolder as apiMoveToFolder,
  reorderAutomations as apiReorderAutomations,
  saveAutomationFolders as apiSaveFolders,
} from "@/services/automationApi";
import { newId } from "@/services/transport/ids";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationFolder } from "@/types/generated/AutomationFolder";
import {
  orderSiblingFolders,
  reorderWithinSlots,
  sortedLevelOrder,
} from "@/utils/connectionTreeTools";
import { errorMessage } from "@/utils/errorMessage";
import {
  currentFolderPlacement,
  folderMoveRefusal,
  placeFolder,
  type FolderPlacement,
} from "@/utils/folderMove";
import { folderIdSet } from "@/utils/folderTree";
import { frontendLog } from "@/utils/frontendLog";
import { showUndoToast } from "@/utils/undoableDelete";

/** The automation folder state and actions of the automations slice. */
export interface AutomationFoldersState {
  /** The list's folders, in sibling order. */
  automationFolders: AutomationFolder[];
  /** Load the folders from the backend. Logs (never throws) on failure. */
  loadAutomationFolders: () => Promise<void>;
  /** Create a folder under `parentId` (`null` = the top level); resolves with its id. */
  addAutomationFolder: (name: string, parentId: string | null) => Promise<string>;
  /** Store a folder's changed fields (its name). */
  updateAutomationFolder: (folder: AutomationFolder) => void;
  /** Open or close one folder; the state is remembered. */
  toggleAutomationFolder: (folderId: string) => void;
  /** Open or close these folders at once (Collapse / Expand all, Alt+click). */
  setAutomationFoldersExpanded: (folderIds: readonly string[], expanded: boolean) => void;
  /**
   * Move a folder under `parentId` to `index` among its new siblings (`null` =
   * last), as a connection folder moves: refused with the reason into itself,
   * a subfolder or beside a same-named sibling, and offering Undo.
   */
  moveAutomationFolder: (folderId: string, parentId: string | null, index: number | null) => void;
  /** Sort a folder's (or the top level's) subfolders and automations by name. */
  sortAutomationFolderByName: (parentId: string | null) => void;
  /** Put automations into a folder (`null` = the top level). */
  moveAutomationsToFolder: (automationIds: readonly string[], folderId: string | null) => void;
  /** Delete a folder for good; what is in it moves to its parent (the Undo flow commits here). */
  deleteAutomationFolder: (folderId: string) => Promise<void>;
}

interface FolderStore {
  automations: Automation[];
  automationFolders: AutomationFolder[];
  loadAutomations: () => Promise<void>;
}

type Set = (partial: Partial<AutomationFoldersState & { automations: Automation[] }>) => void;

/** The automation folder actions, given the slice's `set` and `get`. */
export function automationFolderActions(set: Set, get: () => FolderStore): AutomationFoldersState {
  /** What a failed change shows: its own `toast.failure`, with a title written out. */
  type ShowFailure = (err: unknown) => void;

  /** Reload what is stored after a failed change, and say what failed. */
  const failed = (err: unknown, show: ShowFailure) => {
    frontendLog("app_store", `Automation folder change failed: ${errorMessage(err)}`);
    show(err);
    void get().loadAutomations();
  };

  /** Show `folders` at once and store them. */
  const storeFolders = (folders: AutomationFolder[], show: ShowFailure): Promise<void> => {
    set({ automationFolders: folders });
    return apiSaveFolders(folders).catch((err: unknown) => failed(err, show));
  };

  const runMove = (folderId: string, placement: FolderPlacement, offerUndo: boolean): void => {
    const folders = get().automationFolders;
    const folder = folders.find((f) => f.id === folderId);
    const from = currentFolderPlacement(folders, folderId);
    if (!folder || !from) return;
    const sameParent = from.parentId === placement.parentId;
    if (sameParent && (placement.index ?? Number.MAX_SAFE_INTEGER) === from.index) return;
    const refusal = folderMoveRefusal(folders, folderId, placement.parentId);
    if (refusal) {
      toast.failure({ title: `Couldn't move “${folder.name}”`, reason: refusal });
      return;
    }
    void storeFolders(placeFolder(folders, folderId, placement), (err) =>
      toast.failure({ title: `Couldn't move folder “${folder.name}”`, reason: err })
    ).then(() => {
      if (!offerUndo) return;
      showUndoToast(`Moved “${folder.name}”`, {
        testId: "folder-move-undo-toast",
        onUndo: () => runMove(folderId, from, false),
      });
    });
  };

  const setExpanded = (ids: ReadonlySet<string>, expanded: (f: AutomationFolder) => boolean) => {
    const folders = get().automationFolders.map((f) =>
      ids.has(f.id) ? { ...f, isExpanded: expanded(f) } : f
    );
    void storeFolders(folders, (err) =>
      toast.failure({ title: "Couldn't remember the folder state", reason: err })
    );
  };

  return {
    automationFolders: [],

    loadAutomationFolders: async () => {
      try {
        const folders = await apiListFolders();
        set({ automationFolders: Array.isArray(folders) ? folders : [] });
      } catch (err) {
        frontendLog("app_store", `Failed to load automation folders: ${errorMessage(err)}`);
      }
    },

    addAutomationFolder: async (name, parentId) => {
      const id = newId("automation-folder");
      await storeFolders(
        [...get().automationFolders, { id, name, parentId, isExpanded: true }],
        (err) => toast.failure({ title: `Couldn't create folder “${name}”`, reason: err })
      );
      return id;
    },

    updateAutomationFolder: (folder) => {
      const folders = get().automationFolders.map((f) => (f.id === folder.id ? folder : f));
      void storeFolders(folders, (err) =>
        toast.failure({ title: `Couldn't rename folder “${folder.name}”`, reason: err })
      );
    },

    toggleAutomationFolder: (folderId) => setExpanded(new Set([folderId]), (f) => !f.isExpanded),

    setAutomationFoldersExpanded: (folderIds, expanded) =>
      setExpanded(new Set(folderIds), () => expanded),

    moveAutomationFolder: (folderId, parentId, index) =>
      runMove(folderId, { parentId, index }, true),

    sortAutomationFolderByName: (parentId) => {
      const { automations, automationFolders } = get();
      const known = folderIdSet(automationFolders);
      // An automation whose folder is gone sorts with the top level, where it shows.
      const shown = automations.map((a) => ({
        id: a.id,
        name: a.name,
        folderId: a.folderId && known.has(a.folderId) ? a.folderId : null,
      }));
      const order = sortedLevelOrder(automationFolders, shown, parentId);
      const folders = orderSiblingFolders(automationFolders, parentId, order.folderIds);
      const ids = reorderWithinSlots(
        automations.map((a) => a.id),
        order.connectionIds
      );
      const byId = new Map(automations.map((a) => [a.id, a]));
      set({ automations: ids.map((id) => byId.get(id) as Automation) });
      const sortFailed: ShowFailure = (err) =>
        toast.failure({ title: "Couldn't sort by name", reason: err });
      void storeFolders(folders, sortFailed);
      apiReorderAutomations(ids).catch((err: unknown) => failed(err, sortFailed));
    },

    moveAutomationsToFolder: (automationIds, folderId) => {
      const ids = new Set(automationIds);
      const moving = get().automations.filter(
        (a) => ids.has(a.id) && (a.folderId ?? null) !== folderId
      );
      if (moving.length === 0) return;
      set({
        automations: get().automations.map((a) =>
          ids.has(a.id) ? { ...a, folderId: folderId ?? undefined } : a
        ),
      });
      apiMoveToFolder(
        moving.map((a) => a.id),
        folderId
      ).catch((err: unknown) =>
        failed(err, () =>
          moving.length === 1
            ? toast.failure({ title: `Couldn't move “${moving[0].name}”`, reason: err })
            : toast.failure({ title: `Couldn't move ${moving.length} automations`, reason: err })
        )
      );
    },

    deleteAutomationFolder: async (folderId) => {
      await apiDeleteFolder(folderId);
      await get().loadAutomations();
    },
  };
}

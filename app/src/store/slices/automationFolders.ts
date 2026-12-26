/**
 * The folders of the Automations list (#7907): the one folder tree's store
 * half (`store/folderListActions.ts`) over the automations' own backend
 * calls. Every change shows at once and is then stored; a store that fails
 * reloads the list from disk and says why.
 */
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
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { folderListActions } from "@/store/folderListActions";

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
  const actions = folderListActions<Automation, AutomationFolder>(
    {
      items: () => get().automations,
      folders: () => get().automationFolders,
      setItems: (automations) => set({ automations }),
      setFolders: (automationFolders) => set({ automationFolders }),
      restore: () => get().loadAutomations(),
      newFolderId: () => newId("automation-folder"),
      makeFolder: (folder) => folder,
      things: "automations",
      logName: "Automation folder",
    },
    {
      // Called through, so a test's mock of the API module is read when used.
      saveFolders: (folders) => apiSaveFolders(folders),
      deleteFolder: (id) => apiDeleteFolder(id),
      moveToFolder: (ids, folderId) => apiMoveToFolder(ids, folderId),
      reorder: (ids) => apiReorderAutomations(ids),
    }
  );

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

    addAutomationFolder: actions.add,
    updateAutomationFolder: actions.update,
    toggleAutomationFolder: actions.toggle,
    setAutomationFoldersExpanded: actions.setExpanded,
    moveAutomationFolder: actions.move,
    sortAutomationFolderByName: actions.sortByName,
    moveAutomationsToFolder: actions.moveItemsToFolder,
    deleteAutomationFolder: actions.remove,
  };
}

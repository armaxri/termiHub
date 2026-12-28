import { StateCreator } from "zustand";

import { toast } from "@/components/ui";
import {
  getWorkspaces as apiGetWorkspaces,
  saveWorkspace as apiSaveWorkspace,
  deleteWorkspace as apiDeleteWorkspace,
  duplicateWorkspace as apiDuplicateWorkspace,
  reorderWorkspaces as apiReorderWorkspaces,
  listWorkspaceFolders as apiListFolders,
  saveWorkspaceFolders as apiSaveFolders,
  deleteWorkspaceFolder as apiDeleteFolder,
  moveWorkspacesToFolder as apiMoveToFolder,
} from "@/services/workspaceApi";
import { newId } from "@/services/transport/ids";
import { folderListActions, type FolderListActions } from "@/store/folderListActions";
import type { ListFolder } from "@/types/generated/ListFolder";
import { getActiveWorkspace, setActiveWorkspaceOrThrow } from "@/services/workspaceSettings";
import { reorderAndPersist } from "@/store/listReorder";
import { t, tf } from "@/i18n/catalog";
import type { WorkspaceSummary, WorkspaceDefinition } from "@/types/workspace";
import { frontendLog } from "@/utils/frontendLog";
import { isWorkspaceUnloaded, UNLOADED_WORKSPACE_SAVE_REFUSED } from "@/store/unloadedWorkspaces";
import { openLayoutKey, workspaceLayoutKey } from "@/utils/workspaceLayoutKey";
import { showUndoToast } from "@/utils/undoableDelete";
import { getComposedLayout } from "@/store/layoutHelpers";
import { currentConnectionsView } from "@/store/connectionsBridge";

import type { AppState } from "../appStore";
import { errorMessage } from "@/utils/errorMessage";

/**
 * Workspaces domain slice — a cut of the appStore god-module split,
 * following the earlier slices PR #2880 (file-browser),
 * #2890 (transfers), #2902 (monitoring) and #2909 (connection-tree).
 *
 * Only the cleanly-separable **workspace list / CRUD** surface lives here: the
 * saved-workspace summaries the WorkspaceSidebar lists plus the load / save /
 * delete / duplicate actions that talk to the workspace backend and refresh the
 * list. These have no coupling to the tab / panel-tree / session-lifecycle
 * layout machinery — they only drive `@/services/workspaceApi` and re-read the
 * summaries.
 *
 * The layout-entangled workspace actions stay in `appStore` on purpose and are
 * NOT part of this slice: `launchWorkspace`, `saveCurrentAsWorkspace` and
 * `openWorkspaceEditorTab` depend on module-private layout helpers (session
 * teardown, panel-tree reseeding, `curLayout()`, tab-group capture / window
 * restore, restore-cohort bookkeeping) that belong to the tab/panel-tree +
 * session-lifecycle domain — a dedicated future cut (#2881). Those actions
 * still write {@link WorkspacesSlice.activeWorkspaceName} and call
 * `loadWorkspaces` via `get()`, which works unchanged because they run inside
 * the same composed `AppState`.
 */
/** Options of {@link WorkspacesSlice.saveWorkspaceToBackend}. */
export interface SaveWorkspaceOptions {
  /**
   * The user confirmed replacing a stored workspace the editor could not load
   * (a draft carried in from another window, #8958).
   */
  replaceUnloaded?: boolean;
}

/**
 * The saved layout of the active workspace, keyed (#8956): what the open tabs
 * are compared with to tell whether they still match it.
 */
export interface ActiveWorkspaceBaseline {
  /** The workspace whose saved layout `key` is. */
  id: string;
  /** Its layout's `workspaceLayoutKey`. */
  key: string;
}

export interface WorkspacesSlice {
  /** Saved workspace summaries, as listed by the WorkspaceSidebar. */
  workspaces: WorkspaceSummary[];
  /** The Workspaces list's folders (#9419), in sibling order. */
  workspaceFolders: ListFolder[];
  /**
   * The folder actions of the Workspaces list (#9419): the one folder tree's
   * store half over the workspace backend calls.
   */
  workspaceFolderActions: FolderListActions<ListFolder>;
  /** Name of the workspace currently reflected by the live layout, or `null`. */
  activeWorkspaceName: string | null;
  /**
   * The active workspace's saved layout (#8956), set when it is launched or
   * saved, or `null` when it is not known (no workspace launched or saved in
   * this window since it opened).
   */
  activeWorkspaceBaseline: ActiveWorkspaceBaseline | null;
  /** Load the saved-workspace summaries and the folders from the backend. */
  loadWorkspaces: () => Promise<void>;
  /**
   * Persist a full workspace definition, then refresh the summaries list.
   * Refuses (throws, without writing) a definition whose id an open editor
   * never loaded (#8958), unless `options.replaceUnloaded` says the user
   * agreed to replace the stored workspace.
   */
  saveWorkspaceToBackend: (
    definition: WorkspaceDefinition,
    options?: SaveWorkspaceOptions
  ) => Promise<void>;
  /** Delete a workspace by id, mutating local state only after the backend delete resolves. */
  deleteWorkspaceFromBackend: (workspaceId: string) => Promise<void>;
  /** Duplicate a workspace by id, then refresh the summaries list. */
  duplicateWorkspaceInBackend: (workspaceId: string) => Promise<void>;
  /** Move a workspace in the user's order and store it (#7906). */
  reorderWorkspaces: (oldIndex: number, newIndex: number) => Promise<void>;
  /**
   * Leave the active workspace (#8543): no workspace is active afterwards, so
   * its theme, font, default directory and environment stop applying and the
   * global settings return. The open tabs stay as they are: nothing is closed,
   * so no confirm is needed. It offers the shared Undo (#9801), which makes the
   * workspace active again without relaunching it and puts its saved layout
   * back, so its "changed" mark and Update return. When the open tabs had
   * changed, the toast says those changes were not saved into it.
   */
  leaveWorkspace: () => Promise<void>;
}

/** The open tabs keyed the way {@link ActiveWorkspaceBaseline.key} is compared with. */
function openTabsKey(state: AppState): string {
  return openLayoutKey(
    getComposedLayout(state),
    currentConnectionsView().connections,
    state.tabColors
  );
}

/** The workspace a Leave left, for its Undo (#9801). */
interface LeftWorkspace {
  id: string;
  name: string;
  baseline: ActiveWorkspaceBaseline | null;
}

/**
 * Undo of a Leave (#9801): the workspace becomes active again and gets its
 * saved layout back, without relaunching it, so no session ends. Nothing
 * happens once another workspace became active meanwhile.
 */
async function rejoinWorkspace(
  set: Parameters<StateCreator<AppState>>[0],
  get: () => AppState,
  left: LeftWorkspace
): Promise<void> {
  if (getActiveWorkspace() !== null || get().activeWorkspaceName !== null) return;
  try {
    await setActiveWorkspaceOrThrow(left.id);
  } catch (err) {
    frontendLog("app_store", `Failed to return to workspace: ${errorMessage(err)}`);
    toast.failure({ title: tf("workspace.leave.undoFailed", { name: left.name }), reason: err });
    return;
  }
  set({ activeWorkspaceName: left.name, activeWorkspaceBaseline: left.baseline });
}

export const createWorkspacesSlice: StateCreator<AppState, [], [], WorkspacesSlice> = (
  set,
  get
) => ({
  workspaces: [],
  workspaceFolders: [],
  workspaceFolderActions: folderListActions<WorkspaceSummary, ListFolder>(
    {
      items: () => get().workspaces,
      folders: () => get().workspaceFolders,
      setItems: (workspaces) => set({ workspaces }),
      setFolders: (workspaceFolders) => set({ workspaceFolders }),
      restore: () => get().loadWorkspaces(),
      newFolderId: () => newId("workspace-folder"),
      makeFolder: (folder) => folder,
      things: "workspaces",
      logName: "Workspace folder",
    },
    {
      // Called through, so a test's mock of the API module is read when used.
      saveFolders: (folders) => apiSaveFolders(folders),
      deleteFolder: (id) => apiDeleteFolder(id),
      moveToFolder: (ids, folderId) => apiMoveToFolder(ids, folderId),
      reorder: (ids) => apiReorderWorkspaces(ids),
    }
  ),
  activeWorkspaceName: null,
  activeWorkspaceBaseline: null,

  loadWorkspaces: async () => {
    // The folders load on their own: a failure there still lists the workspaces,
    // each at the top level, where a workspace whose folder is unknown shows.
    const folders = Promise.resolve()
      .then(() => apiListFolders())
      .catch((err: unknown) => {
        frontendLog("app_store", `Failed to load workspace folders: ${errorMessage(err)}`);
        return null;
      });
    try {
      const workspaces = await apiGetWorkspaces();
      set({ workspaces });
    } catch (err) {
      frontendLog("app_store", `Failed to load workspaces: ${errorMessage(err)}`);
    }
    const loaded = await folders;
    if (Array.isArray(loaded)) set({ workspaceFolders: loaded });
  },

  saveWorkspaceToBackend: async (definition, options) => {
    // Never write over a workspace from a draft that was not loaded from it.
    if (isWorkspaceUnloaded(definition.id) && !options?.replaceUnloaded) {
      frontendLog("app_store", `Refused to save unloaded workspace ${definition.id}`);
      throw new Error(UNLOADED_WORKSPACE_SAVE_REFUSED);
    }
    try {
      await apiSaveWorkspace(definition);
      // The editor's Save of the active workspace changes what the open tabs
      // are compared with (#8956). Only this window's groups count.
      if (definition.id === (getActiveWorkspace()?.id ?? get().activeWorkspaceBaseline?.id)) {
        set({
          activeWorkspaceBaseline: {
            id: definition.id,
            key: workspaceLayoutKey(definition.tabGroups.filter((g) => !g.windowId)),
          },
        });
      }
      await get().loadWorkspaces();
    } catch (err) {
      frontendLog("app_store", `Failed to save workspace: ${errorMessage(err)}`);
      throw err;
    }
  },

  deleteWorkspaceFromBackend: async (workspaceId) => {
    // Only mutate local state after the backend delete resolves, and rethrow
    // on failure so the caller can surface the error. A swallowed
    // failure would optimistically remove the item, then silently "un-delete"
    // it on the next loadWorkspaces with no explanation.
    await apiDeleteWorkspace(workspaceId);
    set((state) => ({
      workspaces: state.workspaces.filter((ws) => ws.id !== workspaceId),
    }));
  },

  reorderWorkspaces: (oldIndex, newIndex) =>
    reorderAndPersist(
      {
        current: () => get().workspaces,
        apply: (workspaces) => set({ workspaces }),
        persist: apiReorderWorkspaces,
        thing: "workspace",
      },
      { oldIndex, newIndex }
    ),

  leaveWorkspace: async () => {
    const info = getActiveWorkspace();
    const name = info?.name ?? get().activeWorkspaceName;
    if (name === null) return;
    const baseline = get().activeWorkspaceBaseline;
    const id =
      info?.id ?? baseline?.id ?? get().workspaces.find((ws) => ws.name === name)?.id ?? null;
    // Read before leaving: the comparison needs the baseline that Leave clears.
    const changed = baseline !== null && baseline.id === id && openTabsKey(get()) !== baseline.key;
    try {
      await setActiveWorkspaceOrThrow(null);
    } catch (err) {
      frontendLog("app_store", `Failed to leave workspace: ${errorMessage(err)}`);
      toast.failure({
        title: tf("workspace.leave.failed", { name }),
        reason: err,
        retry: () => void get().leaveWorkspace(),
      });
      return;
    }
    // The "Active" mark and the status-bar item go, the global theme and font return.
    set({ activeWorkspaceName: null, activeWorkspaceBaseline: null });
    if (id === null) return;
    showUndoToast(tf("workspace.leave.done", { name }), {
      description: changed ? t("workspace.leave.changedNote") : undefined,
      testId: "workspace-left-toast",
      onUndo: () => void rejoinWorkspace(set, get, { id, name, baseline }),
    });
  },

  duplicateWorkspaceInBackend: async (workspaceId) => {
    try {
      await apiDuplicateWorkspace(workspaceId);
      await get().loadWorkspaces();
    } catch (err) {
      frontendLog("app_store", `Failed to duplicate workspace: ${errorMessage(err)}`);
      toast.failure({ title: `Couldn't duplicate workspace`, reason: err });
    }
  },
});

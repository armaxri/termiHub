import { StateCreator } from "zustand";

import {
  saveEmbeddedServer as apiSaveEmbeddedServer,
  deleteEmbeddedServer as apiDeleteEmbeddedServer,
  restoreEmbeddedServer as apiRestoreEmbeddedServer,
  startEmbeddedServer as apiStartEmbeddedServer,
  stopEmbeddedServer as apiStopEmbeddedServer,
  reorderEmbeddedServers as apiReorderEmbeddedServers,
  saveEmbeddedServerFolders as apiSaveFolders,
  deleteEmbeddedServerFolder as apiDeleteFolder,
  moveEmbeddedServersToFolder as apiMoveToFolder,
} from "@/services/embeddedServerApi";
import { folderListActions, type FolderListActions } from "@/store/folderListActions";
import { newId } from "@/services/transport/ids";
import type { ListFolder } from "@/types/generated/ListFolder";
import { reorderAndPersist } from "@/store/listReorder";
import { inShownOrder } from "@/utils/serviceOrder";
import { EmbeddedServerConfig, ServerState as EmbeddedServerState } from "@/types/embeddedServer";
import { createTransport, ProjectionClient } from "@/services/transport";
import { toast } from "@/components/ui";
import {
  deleteServicesWithUndo,
  deleteServiceWithUndo,
  type ServiceRemoval,
} from "@/store/serviceDeleteUndo";
import { countedNouns } from "@/utils/deleteWording";
import { isServiceActive, serverServiceState } from "@/utils/serviceState";
import { frontendLog } from "@/utils/frontendLog";

import type { AppState } from "../appStore";
import { errorMessage } from "@/utils/errorMessage";
import {
  clearFailuresOfRunning,
  clearServiceFailure,
  showServiceFailure,
  showServiceOutcome,
} from "../serviceFailureToasts";
import { quotedOr } from "@/utils/failureTitles";

/** The projection region id of the file servers (twin of the Rust const). */
const SERVICES_REGION = "services";

/**
 * The projected `services` view, the twin of the Rust `services_view_from`
 * (`app/src-tauri/src/embedded_servers/projection.rs`).
 */
interface ServicesView {
  servers: EmbeddedServerConfig[];
  states: Record<string, EmbeddedServerState>;
  /** The user put the servers in an order of their own (#9278); else by name. */
  userOrder?: boolean;
  /** Their folders in the Services list (#9278). */
  folders?: ListFolder[];
}

/** The last view the region pushed: what a folder change that failed puts back. */
let _lastView: Partial<ServicesView> | null = null;

/** The list and folders of `view`, as the slice keeps them. */
function listOf(
  view: Partial<ServicesView>
): Pick<EmbeddedServersSlice, "embeddedServers" | "embeddedServerFolders"> {
  return {
    embeddedServers: inShownOrder(view.servers ?? [], view.userOrder),
    embeddedServerFolders: view.folders ?? [],
  };
}

let _client: ProjectionClient | null = null;

/**
 * Embedded HTTP/FTP/TFTP server domain slice (#2113), a cache of the shared
 * `services` region (#6028, F-6): `loadEmbeddedServers` subscribes, and the list,
 * the states and the traffic of every window come from there. The actions only
 * ask the backend; what they changed arrives as a diff, in every window.
 */
export interface EmbeddedServersSlice {
  embeddedServers: EmbeddedServerConfig[];
  embeddedServerStates: Record<string, EmbeddedServerState>;
  /** The first load has finished, whether it found anything or not (#6350). */
  embeddedServersLoaded: boolean;
  loadEmbeddedServers: () => Promise<void>;
  saveEmbeddedServer: (config: EmbeddedServerConfig) => Promise<void>;
  /** Delete a server; the toast offers to undo it. */
  deleteEmbeddedServer: (serverId: string) => Promise<void>;
  /**
   * Delete several servers with one "Deleted N file servers" toast whose one
   * Undo brings them all back (#9698). The caller tells a failure, as for one.
   */
  deleteEmbeddedServers: (serverIds: readonly string[]) => Promise<void>;
  startEmbeddedServer: (serverId: string) => Promise<void>;
  stopEmbeddedServer: (serverId: string) => Promise<void>;
  /** Stop a running server and start it again. */
  restartEmbeddedServer: (serverId: string) => Promise<void>;
  /**
   * Move a server in the user's order and store it (#9278), the shared
   * `reorderAndPersist`. New servers are added at the end.
   */
  reorderEmbeddedServers: (oldIndex: number, newIndex: number) => Promise<void>;
  /** The folders of the file servers in the Services list (#9278), in sibling order. */
  embeddedServerFolders: ListFolder[];
  /** What the file servers' folders do (#9278): the one folder tree's store half. */
  embeddedServerFolderActions: FolderListActions<ListFolder>;
}

/**
 * The delete of one server, for its Undo: the backend keeps the server, its
 * passwords and its place.
 */
function serverDelete(get: () => AppState, serverId: string): ServiceRemoval {
  const found = get().embeddedServers.find((s) => s.id === serverId)?.name;
  const status = get().embeddedServerStates[serverId]?.status;
  return {
    name: found ?? "file server",
    label: quotedOr(found, "the file server"),
    testId: "server-delete-undo-toast",
    wasRunning: isServiceActive(serverServiceState(status)),
    remove: () => apiDeleteEmbeddedServer(serverId),
    restore: () => apiRestoreEmbeddedServer(serverId),
    // As its row's Start does: a failure is told on its row (#6248).
    start: async () => {
      clearServiceFailure("fileServer", serverId);
      try {
        await get().startEmbeddedServer(serverId);
      } catch (err) {
        const title = `Couldn't start ${quotedOr(found, "the file server")}`;
        showServiceFailure(get(), "fileServer", serverId, title, { reason: err });
        throw err;
      }
    },
  };
}

/** The outcome toast of a run change of `serverId` (#9820), as a tunnel's. */
function tellOutcome(get: () => AppState, serverId: string, done: string): void {
  const found = get().embeddedServers.find((s) => s.id === serverId)?.name;
  showServiceOutcome(
    get(),
    "fileServer",
    serverId,
    `${done} ${quotedOr(found, "the file server")}`
  );
}

/** Run `work` (a start or stop of `serverId`), logging what failed before rethrowing it. */
async function logged(serverId: string, what: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (err) {
    frontendLog(
      "embedded_server",
      `Failed to ${what} embedded server ${serverId}: ${errorMessage(err)}`
    );
    throw err;
  }
}

function logDeleteFailure(serverId: string, err: unknown): void {
  frontendLog(
    "embedded_server",
    `Failed to delete embedded server ${serverId}: ${errorMessage(err)}`
  );
}

export const createEmbeddedServersSlice: StateCreator<AppState, [], [], EmbeddedServersSlice> = (
  set,
  get
) => ({
  embeddedServerFolders: [],
  embeddedServerFolderActions: folderListActions<EmbeddedServerConfig, ListFolder>(
    {
      items: () => get().embeddedServers,
      folders: () => get().embeddedServerFolders,
      setItems: (embeddedServers) => set({ embeddedServers }),
      setFolders: (embeddedServerFolders) => set({ embeddedServerFolders }),
      // What the backend last said; nothing to put back before it said anything.
      restore: () => {
        if (_lastView) set(listOf(_lastView));
      },
      newFolderId: () => newId("server-folder"),
      makeFolder: (folder) => folder,
      things: "file servers",
      logName: "File server folder",
    },
    {
      // Called through, so a test's mock of the API module is read when used.
      saveFolders: (folders) => apiSaveFolders(folders),
      deleteFolder: (id) => apiDeleteFolder(id),
      moveToFolder: (ids, folderId) => apiMoveToFolder(ids, folderId),
      reorder: (ids) => apiReorderEmbeddedServers(ids),
    }
  ),
  embeddedServers: [],
  embeddedServerStates: {},
  embeddedServersLoaded: false,

  loadEmbeddedServers: async () => {
    try {
      // Re-subscribing (a re-init, a restored backup) drops the old client first.
      _client?.stop();
      const client = new ProjectionClient(createTransport(), SERVICES_REGION);
      client.onChange((state) => {
        const view = (state.view ?? {}) as Partial<ServicesView>;
        const states = view.states ?? {};
        _lastView = view;
        set({ ...listOf(view), embeddedServerStates: states });
        // A failure toast ends once its server runs, or is gone (#6248).
        clearFailuresOfRunning("fileServer", states, "running");
      });
      await client.start();
      _client = client;
    } catch (err) {
      frontendLog("app_store", `Failed to subscribe to services projection: ${errorMessage(err)}`);
    } finally {
      set({ embeddedServersLoaded: true });
    }
  },

  reorderEmbeddedServers: (oldIndex, newIndex) =>
    reorderAndPersist(
      {
        current: () => get().embeddedServers,
        apply: (embeddedServers) => set({ embeddedServers }),
        persist: apiReorderEmbeddedServers,
        thing: "file server",
      },
      { oldIndex, newIndex }
    ),

  saveEmbeddedServer: async (config) => {
    try {
      await apiSaveEmbeddedServer(config);
    } catch (err) {
      frontendLog("app_store", `Failed to save embedded server: ${errorMessage(err)}`);
      throw err;
    }
  },

  deleteEmbeddedServer: async (serverId) => {
    await deleteServiceWithUndo({
      ...serverDelete(get, serverId),
      // The caller tells the failure (#1427).
      failed: (err, toastId) => {
        toast.dismiss(toastId);
        logDeleteFailure(serverId, err);
      },
    });
  },

  deleteEmbeddedServers: async (serverIds) => {
    const services = serverIds.map((id) => serverDelete(get, id));
    await deleteServicesWithUndo(services, {
      nameOf: (count) => countedNouns("fileServer", count),
      testId: "server-delete-undo-toast",
      // The caller tells the failure (#1427).
      failed: (err, toastId, left) => {
        toast.dismiss(toastId);
        logDeleteFailure(serverIds[services.indexOf(left[0])], err);
      },
    });
  },

  // The row says Starting/Stopping; elsewhere the outcome is told (#9820).
  // The caller tells a failure (`told`, #6248).
  startEmbeddedServer: async (serverId) => {
    await logged(serverId, "start", () => apiStartEmbeddedServer(serverId));
    tellOutcome(get, serverId, "Started");
  },

  stopEmbeddedServer: async (serverId) => {
    await logged(serverId, "stop", () => apiStopEmbeddedServer(serverId));
    tellOutcome(get, serverId, "Stopped");
  },

  restartEmbeddedServer: async (serverId) => {
    await logged(serverId, "stop", () => apiStopEmbeddedServer(serverId));
    await logged(serverId, "start", () => apiStartEmbeddedServer(serverId));
    tellOutcome(get, serverId, "Restarted");
  },
});

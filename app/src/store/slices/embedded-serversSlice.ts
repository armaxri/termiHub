import { StateCreator } from "zustand";

import {
  saveEmbeddedServer as apiSaveEmbeddedServer,
  deleteEmbeddedServer as apiDeleteEmbeddedServer,
  restoreEmbeddedServer as apiRestoreEmbeddedServer,
  startEmbeddedServer as apiStartEmbeddedServer,
  stopEmbeddedServer as apiStopEmbeddedServer,
  reorderEmbeddedServers as apiReorderEmbeddedServers,
} from "@/services/embeddedServerApi";
import { reorderAndPersist } from "@/store/listReorder";
import { inShownOrder } from "@/utils/serviceOrder";
import { EmbeddedServerConfig, ServerState as EmbeddedServerState } from "@/types/embeddedServer";
import { createTransport, ProjectionClient } from "@/services/transport";
import { toast } from "@/components/ui";
import { showUndoToast } from "@/utils/undoableDelete";
import { frontendLog } from "@/utils/frontendLog";

import type { AppState } from "../appStore";
import { errorMessage } from "@/utils/errorMessage";
import { clearFailuresOfRunning } from "../serviceFailureToasts";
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
  startEmbeddedServer: (serverId: string) => Promise<void>;
  stopEmbeddedServer: (serverId: string) => Promise<void>;
  /** Stop a running server and start it again. */
  restartEmbeddedServer: (serverId: string) => Promise<void>;
  /**
   * Move a server in the user's order and store it (#9278), the shared
   * `reorderAndPersist`. New servers are added at the end.
   */
  reorderEmbeddedServers: (oldIndex: number, newIndex: number) => Promise<void>;
}

export const createEmbeddedServersSlice: StateCreator<AppState, [], [], EmbeddedServersSlice> = (
  set,
  get
) => ({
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
        set({
          embeddedServers: inShownOrder(view.servers ?? [], view.userOrder),
          embeddedServerStates: states,
        });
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
    const found = get().embeddedServers.find((s) => s.id === serverId)?.name;
    const name = found ?? "file server";
    try {
      await apiDeleteEmbeddedServer(serverId);
    } catch (err) {
      // Propagate the failure so the caller can show an error toast (#1427).
      frontendLog(
        "embedded_server",
        `Failed to delete embedded server ${serverId}: ${errorMessage(err)}`
      );
      throw err;
    }
    showUndoToast(`Deleted ${name}`, {
      testId: "server-delete-undo-toast",
      onUndo: () =>
        void apiRestoreEmbeddedServer(serverId).catch((err: unknown) =>
          toast.failure({
            title: `Couldn't restore ${quotedOr(found, "the file server")}`,
            reason: err,
          })
        ),
    });
  },

  startEmbeddedServer: async (serverId) => {
    try {
      await apiStartEmbeddedServer(serverId);
    } catch (err) {
      frontendLog(
        "embedded_server",
        `Failed to start embedded server ${serverId}: ${errorMessage(err)}`
      );
      throw err;
    }
  },

  stopEmbeddedServer: async (serverId) => {
    try {
      await apiStopEmbeddedServer(serverId);
    } catch (err) {
      frontendLog(
        "embedded_server",
        `Failed to stop embedded server ${serverId}: ${errorMessage(err)}`
      );
      throw err;
    }
  },

  restartEmbeddedServer: async (serverId) => {
    await get().stopEmbeddedServer(serverId);
    await get().startEmbeddedServer(serverId);
  },
});

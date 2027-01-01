import { StateCreator } from "zustand";

import type { AppState, AgentPendingUpdate, AgentUpdatePending } from "../appStore";
import type { RemoteAgentDefinition, AgentCapabilities, AgentSettings } from "@/types/connection";
import { forgetSerialDevicesOfHost } from "@/utils/serialPorts";
import { persistAgent, removeAgent, reorderAgents as persistAgentOrder } from "@/services/storage";
import {
  cancelAgentUpdateReconnect as apiCancelAgentUpdateReconnect,
  connectAgent as apiConnectAgent,
  disconnectAgent as apiDisconnectAgent,
  shutdownAgent as apiShutdownAgent,
  applyAgentSettings as apiApplyAgentSettings,
  listAgentSessions,
  listAgentConnections,
  saveAgentDefinition,
  updateAgentDefinition as apiUpdateAgentDefinition,
  deleteAgentDefinition,
  createAgentFolder as apiCreateAgentFolder,
  updateAgentFolder as apiUpdateAgentFolder,
  deleteAgentFolder as apiDeleteAgentFolder,
} from "@/services/api";
import {
  buildAgentConnectionCreate,
  buildAgentConnectionMove,
  buildAgentFolderExpanded,
  buildAgentFolderMove,
} from "@/services/agentConnectionPayloads";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";
import type { ConnectionCreateParams } from "@/types/generated/ConnectionCreateParams";
import type { ConnectionUpdateParams } from "@/types/generated/ConnectionUpdateParams";
import type { FolderUpdateParams } from "@/types/generated/FolderUpdateParams";
import type { RemoteAgentConfig } from "@/types/terminal";
import { currentAgentsView, mirrorAgentIntent } from "@/store/agentsBridge";
import { folderMoveRefusal } from "@/utils/folderMove";
import { quoteName } from "@/utils/joinWords";
import { reconnectFailureTitle } from "@/utils/failureTitles";
import { takeAgentConnectTransition } from "@/store/agentConnectTransition";
import {
  markAgentListFailed,
  markAgentListLoaded,
  markAgentListLoading,
} from "@/store/agentListLoad";
import {
  clearAgentDisconnectIntent,
  markAgentDisconnectIntent,
} from "@/store/agentDisconnectIntent";
import { useFileBookmarksStore } from "@/store/fileBookmarksStore";
import type { AgentUpdateFailureKind } from "@/components/AgentUpdateBanner/agentUpdateFailureKind";
import type { AgentUpdateReconnectEvent } from "@/types/generated/AgentUpdateReconnectEvent";
import { toast, type ToastOptions } from "@/components/ui";
import { fireAndForget, frontendError, frontendLog } from "@/utils/frontendLog";
import { backendErrorMessage } from "@/utils/backendErrorCode";
import { errorMessage } from "@/utils/errorMessage";
import { connectionVerb } from "@/utils/connectionStateCopy";
import { tf } from "@/i18n/catalog";
import { agentBookmarkScopePrefix } from "@/utils/fileBookmarkScope";
import { clock } from "@/utils/clock";
import { reconcileAgentFavorites } from "@/utils/agentFavoriteDetails";

/**
 * Remote-agents domain slice (appStore god-module split via
 * #2881): the agent lifecycle actions (add / update / reorder / delete / toggle,
 * connect / disconnect / shutdown, connection-state + capabilities + settings),
 * the agent-hosted connection-definition and folder CRUD, and the per-client
 * update presentation state (`agentUpdates` / `agentUpdatesDismissed` /
 * `agentUpdatePending`) including the coordinated-update notice
 * (`handleAgentUpdatePending` / `handleAgentUpdateReconnect`, #1602, #4489).
 * The agent list, sessions, definitions and folders themselves stay
 * region-authoritative (#2409) — they live in the shared `agents` projection
 * region (`currentAgentsView()`), and these actions are thin backend-command
 * wrappers that mirror `agent.*` intents.
 *
 * Extracted verbatim from the monolithic root store as a behavior-preserving
 * Zustand slice — every action still receives the shared `set`/`get` typed
 * against the full {@link AppState}, so the public store shape and behavior are
 * unchanged. `resolveAgentErrorTabs` stays in the root store: it rewrites the tab
 * trees through the root-local `setAndReseed` layout-region reseed and the
 * `tabContent` by-id map (#2539), so it belongs to the tabs/layout domain.
 */
/**
 * An update this desktop asked an agent for that has not run yet (#7126):
 * `waiting` for the agent's sessions to close, or `applying` (the agent is
 * restarting into it). Kept until the agent comes back on `version`, the user
 * cancels it, or the update turns out not to have happened.
 */
export interface AgentUpdateWaiting {
  /** The version the agent updates to. */
  version: string;
  /** The version the agent ran when the update was asked for. */
  fromVersion?: string;
  /** Sessions it waits for (0 while applying). */
  activeSessions: number;
  /** Waiting for sessions to close, or restarting into the new version. */
  phase: "waiting" | "applying";
}

/**
 * A version an agent update refused (#7882): applying it again cannot work,
 * so the update strip shows why and one next step that can, instead of the
 * offer. Cleared when another version is offered.
 */
export interface AgentUpdateRefused {
  /** The refused version. */
  version: string;
  /** Why it was refused. */
  kind: AgentUpdateFailureKind;
}

export interface AgentsSlice {
  /**
   * Updates this desktop asked for that have not run yet, by agent id (#7126).
   * The strip and the row marker show them until they run, with Cancel.
   */
  agentUpdatesWaiting: Record<string, AgentUpdateWaiting>;
  /** Record (or replace) a waiting update for an agent. */
  setAgentUpdateWaiting: (agentId: string, waiting: AgentUpdateWaiting) => void;
  /** Forget an agent's waiting update (it ran, failed or was cancelled). */
  clearAgentUpdateWaiting: (agentId: string) => void;
  /** Staged/available agent updates by agent id, from `agent.update_available` (#1352). */
  agentUpdates: Record<string, AgentPendingUpdate>;
  /** Per-agent dismissal of the deferred-update banner (#1352). */
  agentUpdatesDismissed: Record<string, boolean>;
  /** Record (or clear) a staged/available update for an agent. */
  setAgentUpdateAvailable: (agentId: string, update: AgentPendingUpdate) => void;
  /** Hide the deferred-update banner for an agent for this session. */
  dismissAgentUpdate: (agentId: string) => void;
  /** The refused update version per agent id (#7882). */
  agentUpdatesRefused: Record<string, AgentUpdateRefused>;
  /** Record that an agent refused `refused.version`. */
  setAgentUpdateRefused: (agentId: string, refused: AgentUpdateRefused) => void;
  /**
   * Coordinated updates in progress on an agent, initiated by another termiHub,
   * from `agent.update_pending` (#1602). Keyed by agent id.
   */
  agentUpdatePending: Record<string, AgentUpdatePending>;
  /**
   * Present an incoming `remote-agent-update-pending` (#1602): record the notice
   * and show the "being updated by another termiHub" waiting notice with a Cancel.
   * The backend has already suspended the agent (the disconnect is the ack the
   * updating host waits for) and reconnects it once for every window (#4489);
   * this window only presents that. A duplicate of the recorded notice is
   * ignored.
   */
  handleAgentUpdatePending: (
    agentId: string,
    requestedByVersion: string,
    estimatedRestartSecs: number
  ) => void;
  /**
   * Present how the backend's coordinated-update reconnect ended (#4489):
   * reconnected (claiming the updated version only when the agent reports the
   * requested one), failed or cancelled (both with a manual Reconnect), or
   * superseded by a newer action (the notice goes away).
   */
  handleAgentUpdateReconnect: (event: AgentUpdateReconnectEvent) => void;
  /** Clear a recorded coordinated-update-pending notice for an agent. */
  clearAgentUpdatePending: (agentId: string) => void;
  /**
   * The user stops the backend's coordinated-update reconnect for an agent
   * (#4311, #4489). The hosted tabs stay resumable; every window then offers a
   * manual Reconnect.
   */
  cancelAgentUpdateReconnect: (agentId: string) => Promise<void>;
  addRemoteAgent: (agent: RemoteAgentDefinition) => void;
  updateRemoteAgent: (agent: RemoteAgentDefinition) => void;
  deleteRemoteAgent: (agentId: string) => void;
  reorderRemoteAgents: (oldIndex: number, newIndex: number) => void;
  toggleRemoteAgent: (agentId: string) => void;
  connectRemoteAgent: (agentId: string, password?: string) => Promise<void>;
  /**
   * Disconnect (detach) a remote agent. By default this is a user Disconnect:
   * the hosted tabs end cleanly with a manual Reconnect (#4309). Pass
   * `{ endHostedSessions: false }` for a suspend-style disconnect that is
   * followed by a reconnect (agent update, Force reconnect), so the hosted tabs
   * keep waiting to resume their sessions.
   *
   * Rejects when the backend disconnect fails (#5278). The action logs the
   * failure but does not toast: the caller owns the user feedback, so a single
   * stop reports one error and a bulk action one summary — never a success
   * toast after a failure, never one store toast per agent. On failure the
   * region entry is left as is, because the agent was not disconnected.
   */
  disconnectRemoteAgent: (
    agentId: string,
    options?: { endHostedSessions?: boolean }
  ) => Promise<void>;
  /**
   * Gracefully shut down a remote agent and disconnect. Background sessions
   * keep running (#7123). Resolves to the agent's active-session count at
   * shutdown, background and in-process together.
   */
  shutdownRemoteAgent: (agentId: string) => Promise<number>;
  setAgentConnectionState: (
    agentId: string,
    state: RemoteAgentDefinition["connectionState"],
    error?: string
  ) => void;
  setAgentCapabilities: (agentId: string, capabilities: AgentCapabilities) => void;
  clearAgentSessions: (agentId: string) => void;
  updateAgentSettings: (agentId: string, settings: AgentSettings) => Promise<void>;
  refreshAgentSessions: (agentId: string) => Promise<void>;
  /** Save a new definition; resolves its id, or `null` when it failed (toasted). */
  saveAgentDef: (agentId: string, definition: ConnectionCreateParams) => Promise<string | null>;
  duplicateAgentDef: (agentId: string, definitionId: string) => Promise<void>;
  /** Update a definition; resolves whether it saved (a failure is toasted). */
  updateAgentDef: (agentId: string, params: ConnectionUpdateParams) => Promise<boolean>;
  moveAgentDefToFolder: (agentId: string, defId: string, folderId: string | null) => Promise<void>;
  bulkMoveAgentDefsToFolder: (
    agentId: string,
    defIds: string[],
    folderId: string | null
  ) => Promise<void>;
  deleteAgentDef: (agentId: string, definitionId: string) => Promise<void>;
  createAgentFolder: (agentId: string, name: string, parentId?: string | null) => Promise<void>;
  updateAgentFolder: (agentId: string, params: FolderUpdateParams) => Promise<void>;
  deleteAgentFolder: (agentId: string, folderId: string) => Promise<void>;
  toggleAgentFolder: (agentId: string, folderId: string) => void;
  /**
   * Move an agent folder into `parentId` (`null` = the agent's top level) by
   * drag, menu or keys (#7986). Refused, with a toast saying why, into itself,
   * a subfolder or beside a same-named folder: the agent does not check.
   */
  moveAgentFolder: (agentId: string, folderId: string, parentId: string | null) => Promise<void>;
  /** Open or close the given agent folders at once (Collapse/Expand all, Alt+click, #7986). */
  setAgentFoldersExpanded: (agentId: string, folderIds: string[], expanded: boolean) => void;
}

/** The plain reason for an agent reply the app could not read (#10048). */
const UNREADABLE_AGENT_REPLY = "The agent's reply couldn't be read.";

/** The toast id for an agent's coordinated-update notice. */
function agentUpdateToastId(agentId: string): string {
  return `agent-update-pending-${agentId}`;
}

/** The agent's display name, for the coordinated-update notices. */
function agentDisplayName(agentId: string): string {
  return currentAgentsView().remoteAgents.find((a) => a.id === agentId)?.name ?? "Agent";
}

/** Drop the coordinated-update notice record for an agent from the state. */
function withoutPending(
  pending: Record<string, AgentUpdatePending>,
  agentId: string
): Partial<AppState> {
  if (!(agentId in pending)) return {};
  const next = { ...pending };
  delete next[agentId];
  return { agentUpdatePending: next };
}

type SliceGet = Parameters<StateCreator<AppState, [], [], AgentsSlice>>[1];

/** A manual Reconnect for the coordinated-update failure and stopped notices. */
function manualReconnectAction(
  get: SliceGet,
  agentId: string
): NonNullable<ToastOptions["action"]> {
  return {
    label: "Reconnect",
    onClick: () => {
      get()
        .connectRemoteAgent(agentId)
        .then(() => {
          // toast-policy: background — the agent reconnects after a background update
          toast.success(`${agentDisplayName(agentId)} reconnected.`, {
            id: agentUpdateToastId(agentId),
          });
        })
        .catch((err: unknown) => {
          toast.error(reconnectFailureTitle(agentDisplayName(agentId)), {
            id: agentUpdateToastId(agentId),
            description: backendErrorMessage(err),
            action: manualReconnectAction(get, agentId),
          });
        });
    },
  };
}

/** The agent's reported definitions with `definition` saved or replaced in them. */
function withDefinition(agentId: string, definition: AgentDefinitionInfo): AgentDefinitionInfo[] {
  const known = currentAgentsView().agentDefinitions[agentId] ?? [];
  return [...known.filter((d) => d.id !== definition.id), definition];
}

/**
 * Bring the agent's starred connections in line with the definitions it
 * reported (#7237): drop a starred one it no longer has and refresh the kept
 * look of the rest, saving the agent only when something changed.
 */
function syncFavorites(
  get: () => AppState,
  agentId: string,
  definitions: readonly AgentDefinitionInfo[]
): void {
  const agent = currentAgentsView().remoteAgents.find((a) => a.id === agentId);
  if (!agent) return;
  const patch = reconcileAgentFavorites(agent, definitions);
  if (patch) get().updateRemoteAgent({ ...agent, ...patch });
}

export const createAgentsSlice: StateCreator<AppState, [], [], AgentsSlice> = (set, get) => ({
  agentUpdatesWaiting: {},

  setAgentUpdateWaiting: (agentId, waiting) => {
    set((s) => ({ agentUpdatesWaiting: { ...s.agentUpdatesWaiting, [agentId]: waiting } }));
  },

  clearAgentUpdateWaiting: (agentId) => {
    set((s) => {
      if (!(agentId in s.agentUpdatesWaiting)) return {};
      const next = { ...s.agentUpdatesWaiting };
      delete next[agentId];
      return { agentUpdatesWaiting: next };
    });
  },

  agentUpdates: {},
  agentUpdatesDismissed: {},

  setAgentUpdateAvailable: (agentId, update) => {
    set((s) => {
      // Another version than the refused one is offered again (#7882).
      const refused = s.agentUpdatesRefused[agentId];
      let agentUpdatesRefused = s.agentUpdatesRefused;
      if (refused && refused.version !== update.availableVersion) {
        agentUpdatesRefused = { ...s.agentUpdatesRefused };
        delete agentUpdatesRefused[agentId];
      }
      return {
        agentUpdates: { ...s.agentUpdates, [agentId]: update },
        // A freshly reported update re-arms the banner even if a prior one was
        // dismissed this session.
        agentUpdatesDismissed: { ...s.agentUpdatesDismissed, [agentId]: false },
        agentUpdatesRefused,
      };
    });
  },

  agentUpdatesRefused: {},

  setAgentUpdateRefused: (agentId, refused) => {
    set((s) => ({ agentUpdatesRefused: { ...s.agentUpdatesRefused, [agentId]: refused } }));
  },

  dismissAgentUpdate: (agentId) => {
    set((s) => ({
      agentUpdatesDismissed: { ...s.agentUpdatesDismissed, [agentId]: true },
    }));
  },

  agentUpdatePending: {},

  handleAgentUpdatePending: (agentId, requestedByVersion, estimatedRestartSecs) => {
    // Ignore a duplicate notice for the update already on screen.
    if (get().agentUpdatePending[agentId]?.requestedByVersion === requestedByVersion) return;

    set((s) => ({
      agentUpdatePending: {
        ...s.agentUpdatePending,
        [agentId]: { requestedByVersion, estimatedRestartSecs, since: clock.now() },
      },
    }));

    // The shared progress toast (#9497) shows the suspend/restart is in
    // progress and resolves in place when the backend reports the outcome. Its
    // Stop stops the backend's reconnect (#4311, #4489), so it says Stop
    // reconnecting (#7125); Hide takes it away while the update goes on.
    toast.progress({
      id: agentUpdateToastId(agentId),
      title: tf("agent.update.byOther", { agent: agentDisplayName(agentId) }),
      description: "Sessions are paused briefly and reconnect automatically.",
      onStop: () => void get().cancelAgentUpdateReconnect(agentId),
      stopLabel: connectionVerb("stopReconnecting"),
    });
  },

  handleAgentUpdateReconnect: (event) => {
    const { agentId, requestedByVersion, agentVersion } = event;
    set((s) => withoutPending(s.agentUpdatePending, agentId));
    const agentName = agentDisplayName(agentId);
    const toastId = agentUpdateToastId(agentId);
    switch (event.outcome) {
      case "reconnected":
        // Only claim the updated version when the agent reports it: a deferred
        // update may not have been applied yet.
        if (agentVersion && agentVersion === requestedByVersion) {
          // toast-policy: background — the agent reconnects after a background update
          toast.success(`${agentName} reconnected to the updated version.`, {
            id: toastId,
            description: `Agent version ${agentVersion}.`,
          });
        } else {
          // toast-policy: background — the agent reconnects after a background update
          toast.success(`${agentName} reconnected.`, {
            id: toastId,
            description: agentVersion
              ? `The agent still reports version ${agentVersion}; the update may not be applied yet.`
              : undefined,
          });
        }
        return;
      case "failed":
        frontendError(
          "app_store",
          `Gave up reconnecting agent ${agentId} after the update: ${event.error ?? "unknown error"}`
        );
        toast.error(`${reconnectFailureTitle(agentName)} after the update`, {
          id: toastId,
          description:
            "The agent did not come back in time; the new version may have failed to start. Reconnecting restores the previous agent if it did, and its sessions resume.",
          action: manualReconnectAction(get, agentId),
        });
        return;
      case "cancelled":
        // toast-policy: explains-outcome — says the sessions are kept and offers a reconnect
        toast.info(`Stopped reconnecting to ${agentName}.`, {
          id: toastId,
          description: "Its sessions are kept and resume when you reconnect.",
          action: manualReconnectAction(get, agentId),
        });
        return;
      case "superseded":
        // A newer action (a manual connect, disconnect, shutdown or delete)
        // owns the agent now; the notice simply goes away.
        toast.dismiss(toastId);
        return;
    }
  },

  cancelAgentUpdateReconnect: async (agentId) => {
    // The backend reports the stop to every window (`cancelled`), which is
    // what resolves the notice.
    try {
      await apiCancelAgentUpdateReconnect(agentId);
    } catch (err) {
      frontendError(
        "app_store",
        `Failed to stop the update reconnect for agent ${agentId}: ${errorMessage(err)}`
      );
      toast.error(`Couldn't stop reconnecting to ${quoteName(agentDisplayName(agentId))}`, {
        id: agentUpdateToastId(agentId),
        description: errorMessage(err),
      });
    }
  },

  clearAgentUpdatePending: (agentId) => {
    set((s) => withoutPending(s.agentUpdatePending, agentId));
  },

  addRemoteAgent: (agent) => {
    // Optimistic append in the authoritative region (#2409), then persist. The
    // backend folds the persisted agent list back at the source (#2403).
    mirrorAgentIntent("agent.add", {
      id: agent.id,
      name: agent.name,
      description: agent.description,
      config: agent.config,
      agentSettings: agent.agentSettings,
      favoriteConnections: agent.favoriteConnections ?? [],
      favoriteConnectionDetails: agent.favoriteConnectionDetails ?? {},
    });
    persistAgent({
      id: agent.id,
      name: agent.name,
      description: agent.description,
      config: agent.config,
      agentSettings: agent.agentSettings,
      favoriteConnections: agent.favoriteConnections ?? [],
      favoriteConnectionDetails: agent.favoriteConnectionDetails ?? {},
    }).catch((err) => {
      frontendLog("app_store", `Failed to persist new agent: ${errorMessage(err)}`);
      toast.failure({ title: `Couldn't save agent ${quoteName(agent.name)}`, reason: err });
    });
  },

  updateRemoteAgent: (agent) => {
    // An update that does not carry the starred connections keeps the saved
    // ones (#7230); an explicit empty list clears them.
    const saved = currentAgentsView().remoteAgents.find((a) => a.id === agent.id);
    const favoriteConnections = agent.favoriteConnections ?? saved?.favoriteConnections ?? [];
    // The same for the starred definitions' last known look (#7237).
    const favoriteConnectionDetails =
      agent.favoriteConnectionDetails ?? saved?.favoriteConnectionDetails ?? {};
    // Optimistic edit in the region (#2409), then persist.
    mirrorAgentIntent("agent.update", {
      id: agent.id,
      name: agent.name,
      description: agent.description,
      config: agent.config,
      agentSettings: agent.agentSettings,
      favoriteConnections,
      favoriteConnectionDetails,
    });
    persistAgent({
      id: agent.id,
      name: agent.name,
      description: agent.description,
      config: agent.config,
      agentSettings: agent.agentSettings,
      favoriteConnections,
      favoriteConnectionDetails,
    }).catch((err) => {
      frontendLog("app_store", `Failed to persist agent update: ${errorMessage(err)}`);
      toast.failure({ title: `Couldn't save agent ${quoteName(agent.name)}`, reason: err });
    });
  },

  reorderRemoteAgents: (oldIndex, newIndex) => {
    // Compute the new id order from the authoritative region view, optimistically
    // reorder it in the region (#2409), then persist the new order.
    const agents = [...currentAgentsView().remoteAgents];
    const [moved] = agents.splice(oldIndex, 1);
    agents.splice(newIndex, 0, moved);
    const agentIds = agents.map((a) => a.id);
    mirrorAgentIntent("agent.reorder", { oldIndex, newIndex });
    persistAgentOrder(agentIds).catch((err) => {
      frontendLog("app_store", `Failed to persist agent reorder: ${errorMessage(err)}`);
      toast.failure({ title: `Couldn't save agent order`, reason: err });
    });
  },

  deleteRemoteAgent: (agentId) => {
    // A deleted agent has nothing to reconnect to (#4311): stop the backend's
    // coordinated-update reconnect, which also drops the notice everywhere.
    if (get().agentUpdatePending[agentId]) {
      apiCancelAgentUpdateReconnect(agentId, { superseded: true }).catch((err: unknown) => {
        frontendError(
          "app_store",
          `Failed to stop the update reconnect for deleted agent ${agentId}: ${errorMessage(err)}`
        );
      });
    }
    // Disconnect first if connected
    const agent = currentAgentsView().remoteAgents.find((a) => a.id === agentId);
    if (agent && agent.connectionState !== "disconnected") {
      // Best-effort transport teardown during delete — a failure leaks the
      // connection, so log it to the LogViewer rather than swallowing it.
      apiDisconnectAgent(agentId).catch((err) => {
        frontendError(
          "app_store",
          `Failed to disconnect agent ${agentId} during delete: ${errorMessage(err)}`
        );
      });
    }
    // Optimistic remove in the region — drops the agent and all of its sub-state
    // (the store's `remove` clears sessions/definitions/folders too, #2409);
    // the persisted-list fold reconciles server-side (#2403).
    mirrorAgentIntent("agent.remove", { id: agentId });
    removeAgent(agentId)
      .then(() => {
        // The backend pruned the agent's file-browser bookmarks (#3562);
        // drop them from the UI cache too.
        const prefix = agentBookmarkScopePrefix(agentId);
        useFileBookmarksStore.getState().forgetScopes((scope) => scope.startsWith(prefix));
        // Its hosts' serial ports are gone with it (#6969).
        forgetSerialDevicesOfHost(agentId);
      })
      .catch((err) => {
        frontendLog("app_store", `Failed to persist agent deletion: ${errorMessage(err)}`);
        toast.failure({
          title: agent
            ? `Couldn't delete agent ${quoteName(agent.name)}`
            : "Couldn't delete the agent",
          reason: err,
        });
      });
  },

  toggleRemoteAgent: (agentId) => {
    // Optimistically flip the sidebar expansion in the authoritative region (#2409).
    mirrorAgentIntent("agent.toggleExpanded", { id: agentId });
  },

  connectRemoteAgent: async (agentId, password) => {
    const agent = currentAgentsView().remoteAgents.find((a) => a.id === agentId);
    if (!agent) return;
    // A manual connect supersedes a running coordinated-update reconnect; the
    // backend stops it and tells every window (#4489).

    // Single-writer rule (#1234): `connectionState` is written ONLY by the
    // backend `agent-state-change` event (via `setAgentConnectionState`). This
    // action just kicks off the request and consumes the returned
    // `capabilities` — it writes no `connecting`/`connected`/`disconnected`
    // states. The backend is authoritative for every transition (it emits
    // "connecting" up front and "connected"/"disconnected" on the outcome),
    // so an optimistic write here could clobber a fast drop → "reconnecting"
    // event that arrives before this promise settles.
    // The agent's expansion before this connect: connect force-expands the
    // sidebar entry, so the region only needs a toggle when it was collapsed.
    const wasExpanded = agent.isExpanded;
    try {
      const config: RemoteAgentConfig = { ...agent.config };
      // A password, or a key's passphrase (#10069): the SSH sign-in reads
      // either from `password`, as a direct SSH connection's does.
      if (password && (config.authMethod === "password" || config.authMethod === "key")) {
        config.password = password;
      }
      const result = await apiConnectAgent(agentId, config, agent.agentSettings);

      // Consume capabilities only (no connectionState write): record the
      // capabilities and the force-expand optimistically in the authoritative
      // region (#2409). `connectionState` stays a single-writer field driven by
      // the `agent-state-change` event (`setAgentConnectionState` →
      // `agent.status`), so it is deliberately not written here.
      mirrorAgentIntent("agent.setCapabilities", {
        id: agentId,
        capabilities: result.capabilities,
      });
      if (!wasExpanded) mirrorAgentIntent("agent.toggleExpanded", { id: agentId });

      // The session/definition refresh is owned by the "connected" event
      // (`setAgentConnectionState`), so it runs exactly once per connect and
      // also covers the reconnect path — do not refresh here (de-dup).
    } catch (err) {
      frontendLog("app_store", `Failed to connect agent ${agentId}: ${backendErrorMessage(err)}`);
      // No optimistic "disconnected" write: the backend emits "disconnected"
      // on every connect-failure path, so the event will drive the state.
      throw err;
    }
  },

  disconnectRemoteAgent: async (agentId, options) => {
    // Record the intent before asking the backend: its "disconnected" event can
    // land before this call resolves, and the handler must see a user end, not a
    // drop that arms a reconnect loop which can never succeed (#4309).
    const endHostedSessions = options?.endHostedSessions ?? true;
    // The backend also stops a coordinated-update reconnect on this disconnect
    // and tells every window (#4489).
    if (endHostedSessions) markAgentDisconnectIntent(agentId);
    try {
      // The backend carries the same choice on its "disconnected" event, so every
      // window — not only this one — ends or resumes the hosted tabs (#4447).
      if (endHostedSessions) await apiDisconnectAgent(agentId);
      else await apiDisconnectAgent(agentId, { endHostedSessions: false });
    } catch (err) {
      if (endHostedSessions) clearAgentDisconnectIntent(agentId);
      frontendLog("app_store", `Failed to disconnect agent ${agentId}: ${errorMessage(err)}`);
      // The caller reports the failure (#5278): a single stop toasts it, a bulk
      // action folds it into one summary.
      throw err;
    }
    // Optimistically force the region entry to disconnected and clear its live
    // sessions/folders (the store's `disconnect` does exactly this, #2409).
    mirrorAgentIntent("agent.disconnect", { id: agentId });
  },

  shutdownRemoteAgent: async (agentId) => {
    // Unlike disconnect, shutdown also stops the agent process, with its
    // tunnels, services and in-process sessions. Background (daemon) sessions
    // are detached, not stopped: they keep running and reattach on the next
    // connect (#7123). The backend returns the agent's total active-session
    // count, background and in-process together.
    // As with disconnect, the hosted tabs end cleanly rather than reconnecting
    // to an agent that was stopped on purpose (#4309).
    markAgentDisconnectIntent(agentId);
    let detached: number;
    try {
      detached = await apiShutdownAgent(agentId);
    } catch (err) {
      clearAgentDisconnectIntent(agentId);
      throw err;
    }
    // As with disconnect, optimistically force the region entry to disconnected
    // and clear its live sessions/folders (#2409).
    mirrorAgentIntent("agent.disconnect", { id: agentId });
    return detached;
  },

  setAgentConnectionState: (agentId, connectionState, error) => {
    // Single writer for `connectionState` (#1234): only the backend
    // `agent-state-change` event reaches this setter. Read the previous state
    // from the authoritative region to guard the once-per-connect refresh below.
    const previous = currentAgentsView().remoteAgents.find(
      (a) => a.id === agentId
    )?.connectionState;

    // Optimistically set the connection state in the region (#2409). This is the
    // single writer for `connectionState` (#1234); the store's `set_status`
    // tracks `lastError` across auto-reconnect exhaustion (#1236) with the same
    // rules the frontend used — record it on `disconnected` (falling back to the
    // stored one), clear it on `connecting`/`connected`, leave it otherwise.
    mirrorAgentIntent("agent.status", { id: agentId, state: connectionState, error });

    // The refresh of sessions/definitions is owned by the transition INTO
    // "connected" — this is the single, de-duped refresh per connect.
    // Guarding on the previous state keeps a redundant/duplicate "connected"
    // event from triggering a second refresh, and it also covers the
    // reconnect path (reconnecting → connected) which never runs
    // `connectRemoteAgent`. The region alone cannot tell the transition: the
    // backend's fold often has it at "connected" before this event (#7483).
    if (takeAgentConnectTransition(agentId, connectionState, previous)) {
      // Until the refresh returns, the row says the list is loading rather than
      // "No connections yet" (#7453).
      markAgentListLoading(agentId);
      void get().refreshAgentSessions(agentId);
    }
  },

  clearAgentSessions: (agentId) => {
    // Optimistically empty the region's live-session list for the agent (#2409).
    mirrorAgentIntent("agent.clearSessions", { id: agentId });
  },

  setAgentCapabilities: (agentId, capabilities) => {
    // Optimistically record the negotiated capabilities in the region (#2409).
    mirrorAgentIntent("agent.setCapabilities", { id: agentId, capabilities });
  },

  updateAgentSettings: async (agentId, settings) => {
    await apiApplyAgentSettings(agentId, settings);
    // Optimistically apply just the settings in the region (#2409).
    mirrorAgentIntent("agent.applySettings", { id: agentId, agentSettings: settings });
  },

  refreshAgentSessions: async (agentId) => {
    try {
      const [sessions, connectionsData] = await Promise.all([
        listAgentSessions(agentId),
        listAgentConnections(agentId),
      ]);
      // Optimistically replace the agent's live sessions plus its saved
      // definitions and folders in the region in one shot (the once-per-connect
      // refresh set, #2409).
      mirrorAgentIntent("agent.refresh", {
        id: agentId,
        sessions,
        definitions: connectionsData.connections,
        folders: connectionsData.folders,
      });
      markAgentListLoaded(
        agentId,
        connectionsData.connections.length + connectionsData.folders.length
      );
      syncFavorites(get, agentId, connectionsData.connections);
    } catch (err) {
      markAgentListFailed(agentId);
      frontendLog(
        "app_store",
        `Failed to refresh agent sessions for ${agentId}: ${errorMessage(err)}`
      );
      // A reply the app could not read throws a TypeError ("Cannot read
      // properties of undefined"): say so plainly and keep the exception text
      // behind Details (#10048). A backend error keeps its own reason.
      const unreadable = err instanceof TypeError;
      toast.failure({
        title: `Couldn't load agent sessions`,
        reason: unreadable ? UNREADABLE_AGENT_REPLY : err,
        details: unreadable ? [errorMessage(err)] : undefined,
        retry: () => void get().refreshAgentSessions(agentId),
      });
    }
  },

  saveAgentDef: async (agentId, definition) => {
    try {
      const saved = await saveAgentDefinition(agentId, definition);
      // Optimistically upsert the saved definition in the region (#2409).
      mirrorAgentIntent("agent.saveDefinition", { id: agentId, definition: saved });
      syncFavorites(get, agentId, withDefinition(agentId, saved));
      return saved.id;
    } catch (err) {
      frontendLog(
        "app_store",
        `Failed to save agent definition on ${agentId}: ${errorMessage(err)}`
      );
      toast.failure({ title: `Couldn't save connection`, reason: err });
      return null;
    }
  },

  duplicateAgentDef: async (agentId, definitionId) => {
    const original = currentAgentsView().agentDefinitions[agentId]?.find(
      (d) => d.id === definitionId
    );
    if (!original) return;
    await get().saveAgentDef(
      agentId,
      buildAgentConnectionCreate(
        {
          name: `Copy of ${original.name}`,
          type: original.sessionType,
          config: original.config,
          persistent: original.persistent,
          terminalOptions: original.terminalOptions,
          icon: original.icon,
          iconColor: original.iconColor,
          iconEmoji: original.iconEmoji,
          description: original.description,
        },
        original.folderId
      )
    );
  },

  deleteAgentDef: async (agentId, definitionId) => {
    try {
      await deleteAgentDefinition(agentId, definitionId);
      // Optimistically remove the definition from the region (#2409).
      mirrorAgentIntent("agent.deleteDefinition", { id: agentId, definitionId });
      syncFavorites(
        get,
        agentId,
        (currentAgentsView().agentDefinitions[agentId] ?? []).filter((d) => d.id !== definitionId)
      );
    } catch (err) {
      frontendLog(
        "app_store",
        `Failed to delete agent definition on ${agentId}: ${errorMessage(err)}`
      );
      toast.failure({ title: `Couldn't delete connection`, reason: err });
    }
  },

  updateAgentDef: async (agentId, params) => {
    try {
      const updated = await apiUpdateAgentDefinition(agentId, params);
      // Optimistically replace the definition by id in the region (#2409).
      mirrorAgentIntent("agent.updateDefinition", { id: agentId, definition: updated });
      syncFavorites(get, agentId, withDefinition(agentId, updated));
      return true;
    } catch (err) {
      frontendLog(
        "app_store",
        `Failed to update agent definition on ${agentId}: ${errorMessage(err)}`
      );
      toast.failure({ title: `Couldn't update connection`, reason: err });
      return false;
    }
  },

  moveAgentDefToFolder: async (agentId, defId, folderId) => {
    await get().updateAgentDef(agentId, buildAgentConnectionMove(defId, folderId));
  },

  bulkMoveAgentDefsToFolder: async (agentId, defIds, folderId) => {
    await Promise.all(defIds.map((defId) => get().moveAgentDefToFolder(agentId, defId, folderId)));
  },

  createAgentFolder: async (agentId, name, parentId) => {
    try {
      const folder = await apiCreateAgentFolder(agentId, name, parentId);
      // Optimistically append the folder to the region (#2409).
      mirrorAgentIntent("agent.createFolder", { id: agentId, folder });
    } catch (err) {
      frontendLog("app_store", `Failed to create agent folder on ${agentId}: ${errorMessage(err)}`);
      toast.failure({ title: `Couldn't create folder`, reason: err });
    }
  },

  updateAgentFolder: async (agentId, params) => {
    // A rename carries a new `name`; other prop updates (e.g. expansion state)
    // stay silent so we do not toast on bookkeeping writes.
    const isRename = typeof params.name === "string";
    try {
      const updated = await apiUpdateAgentFolder(agentId, params);
      // Optimistically replace the folder by id in the region (#2409).
      mirrorAgentIntent("agent.updateFolder", { id: agentId, folder: updated });
    } catch (err) {
      frontendLog("app_store", `Failed to update agent folder on ${agentId}: ${errorMessage(err)}`);
      if (isRename) {
        toast.failure({ title: `Couldn't rename folder`, reason: err });
      }
    }
  },

  deleteAgentFolder: async (agentId, folderId) => {
    try {
      await apiDeleteAgentFolder(agentId, folderId);
      // Optimistically remove the folder and reparent its child definitions to
      // the root (the store's `delete_folder` does both, #2409).
      mirrorAgentIntent("agent.deleteFolder", { id: agentId, folderId });
    } catch (err) {
      frontendLog("app_store", `Failed to delete agent folder on ${agentId}: ${errorMessage(err)}`);
      toast.failure({ title: `Couldn't delete folder`, reason: err });
    }
  },

  toggleAgentFolder: (agentId, folderId) => {
    const existing = (currentAgentsView().agentFolders[agentId] ?? []).find(
      (f) => f.id === folderId
    );
    if (!existing) return;
    const folder = { ...existing, isExpanded: !existing.isExpanded };
    // Optimistically replace the folder (with its flipped expansion) in the
    // region (#2409), then fire-and-forget persist the expansion state.
    mirrorAgentIntent("agent.updateFolder", { id: agentId, folder });
    fireAndForget(
      apiUpdateAgentFolder(agentId, buildAgentFolderExpanded(folderId, folder.isExpanded)),
      `persist agent folder ${folderId} expansion`
    );
  },

  moveAgentFolder: async (agentId, folderId, parentId) => {
    const folders = currentAgentsView().agentFolders[agentId] ?? [];
    const refusal = folderMoveRefusal(folders, folderId, parentId);
    if (refusal) {
      toast.failure({ title: `Couldn't move folder`, reason: refusal });
      return;
    }
    try {
      const updated = await apiUpdateAgentFolder(agentId, buildAgentFolderMove(folderId, parentId));
      mirrorAgentIntent("agent.updateFolder", { id: agentId, folder: updated });
    } catch (err) {
      frontendLog("app_store", `Failed to move agent folder on ${agentId}: ${errorMessage(err)}`);
      toast.failure({ title: `Couldn't move folder`, reason: err });
    }
  },

  setAgentFoldersExpanded: (agentId, folderIds, expanded) => {
    const wanted = new Set(folderIds);
    for (const existing of currentAgentsView().agentFolders[agentId] ?? []) {
      if (!wanted.has(existing.id) || existing.isExpanded === expanded) continue;
      // Like a toggle: the region first, then persist each change.
      mirrorAgentIntent("agent.updateFolder", {
        id: agentId,
        folder: { ...existing, isExpanded: expanded },
      });
      fireAndForget(
        apiUpdateAgentFolder(agentId, buildAgentFolderExpanded(existing.id, expanded)),
        `persist agent folder ${existing.id} expansion`
      );
    }
  },
});

import { StateCreator } from "zustand";

import { toast } from "@/components/ui";
import {
  createTransport,
  newClientId,
  newIntentId,
  ProjectionClient,
  type IntentAck,
  type Transport,
} from "@/services/transport";
import { TunnelConfig, TunnelState, TunnelStatus } from "@/types/tunnel";
import { fireAndForget, frontendLog } from "@/utils/frontendLog";

import type { AppState } from "../appStore";
import { errorMessage } from "@/utils/errorMessage";
import {
  deleteServicesWithUndo,
  deleteServiceWithUndo,
  type ServiceRemoval,
} from "@/store/serviceDeleteUndo";
import { countedNouns } from "@/utils/deleteWording";
import { isServiceActive, tunnelServiceState } from "@/utils/serviceState";
import { clock } from "@/utils/clock";
import {
  clearFailuresOfRunning,
  clearServiceFailure,
  showServiceFailure,
  showServiceOutcome,
  type ServiceScreen,
} from "../serviceFailureToasts";
import { quotedOr } from "@/utils/failureTitles";
import { reorderAndPersist } from "@/store/listReorder";
import { inShownOrder } from "@/utils/serviceOrder";
import { folderListActions, type FolderListActions } from "@/store/folderListActions";
import { newId } from "@/services/transport/ids";
import type { ListFolder } from "@/types/generated/ListFolder";

/** The projection region id for the SSH-tunnels domain (twin of the Rust const). */
const TUNNELS_REGION = "tunnels";

/**
 * The projected `tunnels` region view model — the twin of the Rust
 * `tunnel_view_from` (`app/src-tauri/src/tunnel/projection.rs`): the saved config
 * list plus live per-id state. The slice splits it back into the `tunnels` /
 * `tunnelStates` shape the UI has always rendered from.
 */
interface TunnelsView {
  tunnels: TunnelConfig[];
  states: Record<string, TunnelState>;
  /** The user put the tunnels in an order of their own (#9278); else by name. */
  userOrder?: boolean;
  /** Their folders in the Services list (#9278). */
  folders?: ListFolder[];
}

/** The last view the region pushed: what a folder change that failed puts back. */
let _lastView: Partial<TunnelsView> | null = null;

/** The list and folders of `view`, as the slice keeps them. */
function listOf(view: Partial<TunnelsView>): Pick<TunnelSlice, "tunnels" | "tunnelFolders"> {
  return {
    tunnels: inShownOrder(view.tunnels ?? [], view.userOrder),
    tunnelFolders: view.folders ?? [],
  };
}

// In-flight guards for tunnel start/stop (GAP 4, #1141). A rapid double-click on
// Start/Stop for a tunnel that is already `connecting` must not fire a second
// intent — that produces spurious "already active/connecting" error toasts and
// can flip the visible state. We track the id of each tunnel whose start/stop
// intent has not yet been acked and no-op any re-entrant call for the same id.
const _tunnelStartInFlight = new Set<string>();
const _tunnelStopInFlight = new Set<string>();

// Start/reconnect outcome tracking (#2169, #9820). `tunnel.start` /
// `tunnel.reconnect` are fire-and-forget: the ack only confirms the start was
// *accepted*, and the real connecting → connected / error transition arrives
// later as a projected status diff. So the attempt is watched until the
// projected status settles: on `connected` its outcome is told, on `error` its
// failure (#2169). Neither is toasted while the tunnel's row or Activity is on
// screen, and no loading toast shows meanwhile: the row says Starting (#9820),
// the same as a file server's.
//
// Keyed by tunnel id → the attempt's verb. The map is intentionally per-client
// (module-local), so only the initiating client tells the outcome — a
// mid-session death or another client's start (which this client never
// dispatched) surfaces only as the Error status badge, never a toast here.
//
// The watch is set BEFORE the intent is dispatched (#6216): the backend starts
// on its own thread, so a start that fails at once can push its `error` diff
// ahead of the ack. And it is armed only once the row has left the state it
// had when the attempt began, so a Retry from `error` is not answered by the
// old error, while a Retry that fails the same way again still is.
interface FirstConnectWatch {
  /** The verb of the attempt ("Couldn't start …" / "Couldn't reconnect …"). */
  verb: "start" | "reconnect";
  /** Whether the row has moved since the attempt began, so what it says now answers it. */
  armed: boolean;
  /** Ends a start the row never shows (it changed nothing there), see {@link UNSEEN_START_MS}. */
  timer?: ReturnType<typeof setTimeout>;
}
const _awaitingFirstConnect = new Map<string, FirstConnectWatch>();

/**
 * How long after its ack a start may leave the row as it was before it is no
 * longer watched (#6216). A start the backend refuses before it begins (a
 * waiting tunnel that still cannot start) changes nothing; the row says why.
 */
const UNSEEN_START_MS = 10_000;

/** Stop watching `tunnelId`'s attempt. */
function unwatch(tunnelId: string): void {
  const watch = _awaitingFirstConnect.get(tunnelId);
  if (watch?.timer) clock.clearTimeout(watch.timer);
  _awaitingFirstConnect.delete(tunnelId);
}

/**
 * Watch a start/reconnect attempt's row for its end (#6216). A new attempt
 * takes the last one's failure toast away (#6248): what it said is being tried
 * again. One watch per tunnel.
 */
function watchAttempt(
  tunnelId: string,
  verb: FirstConnectWatch["verb"],
  status: TunnelStatus | undefined
): void {
  unwatch(tunnelId);
  clearServiceFailure("tunnel", tunnelId);
  // From a resting state the next settled status answers it; from one that
  // already says how an attempt ended, only one after the row moved does.
  const armed = status === undefined || !(status === "error" || SETTLED_STATUSES.has(status));
  _awaitingFirstConnect.set(tunnelId, { verb, armed });
}

/** After the ack: stop watching an attempt the row does not show, in a while. */
function expireUnseen(tunnelId: string): void {
  const watch = _awaitingFirstConnect.get(tunnelId);
  if (!watch || watch.armed) return;
  watch.timer = clock.setTimeout(() => {
    if (_awaitingFirstConnect.get(tunnelId) !== watch || watch.armed) return;
    _awaitingFirstConnect.delete(tunnelId);
  }, UNSEEN_START_MS);
}

// The projection transport + `tunnels` region client, shared across the slice.
// Both are created lazily on first use (`loadTunnels` / the first intent) so the
// slice imports cleanly in a non-Tauri context (e.g. unit tests), where
// `createTransport` throws and the failure is caught and logged.
let _transport: Transport | null = null;
let _client: ProjectionClient | null = null;
// A stable per-session identity for dispatched intents (fan-out / audit only;
// the diff is fanned out to every subscriber regardless of who dispatched it).
const _clientId = newClientId();

function transport(): Transport {
  if (!_transport) {
    _transport = createTransport();
  }
  return _transport;
}

/** Dispatch a `tunnel.*` intent and resolve with its ack receipt. */
async function dispatchTunnelIntent(kind: string, payload: unknown): Promise<IntentAck> {
  return transport().dispatch({ intentId: newIntentId(), kind, payload, clientId: _clientId });
}

/** Throw a rejected intent's error so the caller's toast/catch path fires. */
function throwIfRejected(ack: IntentAck, what: string): void {
  if (ack.status === "rejected") {
    throw new Error(ack.error?.message ?? `Failed to ${what}`);
  }
}

/**
 * The statuses that answer a start besides an error: from here on the row says
 * how it is going. `notReachable`: the agent did not answer the start; `waiting`:
 * it starts by itself later; `stopping`: it was stopped meanwhile (#6028).
 */
const SETTLED_STATUSES: ReadonlySet<TunnelStatus> = new Set<TunnelStatus>([
  "connected",
  "notReachable",
  "waiting",
  "stopping",
]);

/**
 * Tell the outcome (#2169, #9820) of any start/reconnect THIS client
 * dispatched whose projected status just settled, then stop tracking it.
 *
 * Driven purely from the projected status diff (never from re-serialising the
 * handshake): we compare the previously cached states against the freshly pushed
 * ones and act only on a genuine transition.
 * - `→ connected`: the handshake succeeded — tell it where the row is not on
 *   screen (#9820); the status dot shows it otherwise (#5859). Then stop
 *   watching, so a later mid-session drop to `error` is a badge, not a toast.
 * - `→ error`: the handshake failed — tell the failure (#2169). A watch begun on a row that already showed an end is armed
 *   only once the row moves (#6216), so that stale `error` is not mistaken for
 *   this attempt's; after it ends the watch is gone, so nothing re-toasts.
 *   The failure toast is keyed to the tunnel (#6248) and left out while its
 *   row or Activity shows the error already.
 */
function resolveAttempts(
  prevStates: Record<string, TunnelState>,
  nextStates: Record<string, TunnelState>,
  tunnels: TunnelConfig[],
  screen: ServiceScreen
): void {
  if (_awaitingFirstConnect.size === 0) return;
  for (const [id, watch] of _awaitingFirstConnect) {
    const { verb } = watch;
    const nextStatus = nextStates[id]?.status;
    const found = tunnels.find((t) => t.id === id)?.name;
    const label = quotedOr(found, "the tunnel");
    if (!watch.armed) {
      // Until the row moves, what it says is the last attempt's end. Once it
      // has, what it says answers this one, a move straight to an end included.
      if (nextStatus === undefined || nextStatus === prevStates[id]?.status) continue;
      watch.armed = true;
    }
    if (nextStatus === "error") {
      const detail = nextStates[id]?.error ?? "connection failed";
      unwatch(id);
      showServiceFailure(screen, "tunnel", id, `Couldn't ${verb} ${label}`, { reason: detail });
    } else if (nextStatus && SETTLED_STATUSES.has(nextStatus)) {
      unwatch(id);
      // `notReachable`, `waiting`, `stopping`: the row says how it goes on.
      if (nextStatus === "connected") {
        const done = verb === "start" ? "Started" : "Restarted";
        showServiceOutcome(screen, "tunnel", id, `${done} ${label}`);
      }
    }
  }
}

/**
 * SSH tunnel domain slice — migrated onto the stateless-UI projection substrate
 * (#2150, the Phase-2 pilot of #2139).
 *
 * The authoritative tunnel state and lifecycle live in the Rust `TunnelManager`,
 * projected as the shared, versioned `tunnels` region. This slice is now a dumb
 * cache: `loadTunnels` subscribes to the region and mirrors each pushed view
 * model into `tunnels` / `tunnelStates`; the UI renders from those exactly as
 * before. User actions dispatch `tunnel.*` intents (pessimistic — the resulting
 * status/config change is reflected only when its projection diff arrives, never
 * optimistically). A start, stop or restart shows on the tunnel's row; its
 * outcome is toasted only where the row is not on screen, a start's once the
 * actual `connected`/`error` transition arrives (#9820).
 */
export interface TunnelSlice {
  tunnels: TunnelConfig[];
  tunnelStates: Record<string, TunnelState>;
  /** The first load has finished, whether it found anything or not (#6350). */
  tunnelsLoaded: boolean;
  loadTunnels: () => Promise<void>;
  saveTunnel: (config: TunnelConfig) => Promise<void>;
  /**
   * Delete a tunnel. With `undoable`, the success toast carries a 10 s Undo
   * that re-creates the deleted config (and a chained companion removed with
   * it) under the same id (#5158); the restored tunnel starts stopped.
   */
  deleteTunnel: (tunnelId: string, options?: { undoable?: boolean }) => Promise<void>;
  /**
   * Delete several tunnels with one "Deleted N tunnels" toast whose one Undo
   * brings them all back (#9698), each as {@link deleteTunnel}'s Undo does.
   */
  deleteTunnels: (tunnelIds: readonly string[]) => Promise<void>;
  startTunnel: (tunnelId: string) => Promise<void>;
  stopTunnel: (tunnelId: string) => Promise<void>;
  /** Force-reconnect a connected tunnel (stop + start), for a stale-but-green tunnel (#1243). */
  reconnectTunnel: (tunnelId: string) => Promise<void>;
  /**
   * Make the next try of a reconnecting tunnel now (#6063). Its row shows how it
   * goes, so there is no toast; a try that fails is followed by the next one.
   */
  retryTunnelNow: (tunnelId: string) => Promise<void>;
  /** Ask the agents about the tunnels they forward, now (#6068). */
  checkTunnelsAgain: () => Promise<void>;
  /** Take back the stop of a tunnel that its agent has not got yet (#6076). */
  keepTunnelRunning: (tunnelId: string) => Promise<void>;
  /**
   * A terminal session for the saved SSH connection `connectionId` just
   * connected: start the tunnels bound to it with `startWithConnection`.
   * No-op (no intent) when none are bound. The backend selects the
   * tunnels and skips any already active, so a repeat call is harmless; each
   * start's status arrives as a projection diff (the sidebar badge), with no
   * toast — the session's own "Connected" toast is the user-facing signal.
   */
  startConnectionTunnels: (connectionId: string) => Promise<void>;
  /**
   * Move a tunnel in the user's order and store it (#9278): the shared
   * `reorderAndPersist`, so the new order shows at once and comes back on a
   * failure. New tunnels are added at the end.
   */
  reorderTunnels: (oldIndex: number, newIndex: number) => Promise<void>;
  /** The folders of the tunnels in the Services list (#9278), in sibling order. */
  tunnelFolders: ListFolder[];
  /** What the tunnels' folders do (#9278): the one folder tree's store half. */
  tunnelFolderActions: FolderListActions<ListFolder>;
}

/** Dispatch a `tunnel.*` folder intent; a refusal throws its reason. */
async function folderIntent(kind: string, payload: unknown, what: string): Promise<void> {
  throwIfRejected(await dispatchTunnelIntent(kind, payload), what);
}

/**
 * The delete of one tunnel, for its Undo (#9553): the backend keeps the tunnel
 * and its companion hop, with their places; `tunnel.restore` puts them back.
 */
function tunnelDelete(get: () => AppState, tunnelId: string): ServiceRemoval {
  const found = get().tunnels.find((t) => t.id === tunnelId)?.name;
  const status = get().tunnelStates[tunnelId]?.status;
  return {
    name: found ?? "tunnel",
    label: quotedOr(found, "the tunnel"),
    testId: "tunnel-delete-undo-toast",
    wasRunning: isServiceActive(tunnelServiceState(status)),
    remove: async () =>
      throwIfRejected(
        await dispatchTunnelIntent("tunnel.remove", { id: tunnelId }),
        "delete tunnel"
      ),
    restore: async () =>
      throwIfRejected(
        await dispatchTunnelIntent("tunnel.restore", { id: tunnelId }),
        "restore tunnel"
      ),
    start: () => get().startTunnel(tunnelId),
  };
}

export const createTunnelSlice: StateCreator<AppState, [], [], TunnelSlice> = (set, get) => ({
  tunnelFolders: [],
  tunnelFolderActions: folderListActions<TunnelConfig, ListFolder>(
    {
      items: () => get().tunnels,
      folders: () => get().tunnelFolders,
      setItems: (tunnels) => set({ tunnels }),
      setFolders: (tunnelFolders) => set({ tunnelFolders }),
      // What the backend last said; nothing to put back before it said anything.
      restore: () => {
        if (_lastView) set(listOf(_lastView));
      },
      newFolderId: () => newId("tunnel-folder"),
      makeFolder: (folder) => folder,
      things: "tunnels",
      logName: "Tunnel folder",
    },
    {
      saveFolders: (folders) => folderIntent("tunnel.saveFolders", { folders }, "save folders"),
      deleteFolder: (id) => folderIntent("tunnel.deleteFolder", { id }, "delete the folder"),
      moveToFolder: (ids, folderId) =>
        folderIntent("tunnel.moveToFolder", { ids, folderId }, "move to the folder"),
      reorder: (ids) => folderIntent("tunnel.reorder", { ids }, "store the tunnel order"),
    }
  ),
  tunnels: [],
  tunnelStates: {},
  tunnelsLoaded: false,

  loadTunnels: async () => {
    try {
      // Re-subscribing (e.g. a re-init) drops the previous region client first,
      // and any pending start watches with it (they belong to the old
      // session's dispatches).
      _client?.stop();
      for (const id of [..._awaitingFirstConnect.keys()]) unwatch(id);
      const client = new ProjectionClient(transport(), TUNNELS_REGION);
      client.onChange((state) => {
        const view = (state.view ?? {}) as Partial<TunnelsView>;
        const nextStates = view.states ?? {};
        // Settle pending start watches against the previously cached states
        // BEFORE overwriting them (#2169).
        resolveAttempts(get().tunnelStates, nextStates, view.tunnels ?? [], get());
        // A failure toast ends once its tunnel runs, or is gone (#6248).
        clearFailuresOfRunning("tunnel", nextStates, "connected");
        _lastView = view;
        set({ ...listOf(view), tunnelStates: nextStates });
      });
      await client.start();
      _client = client;
    } catch (err) {
      frontendLog("app_store", `Failed to subscribe to tunnels projection: ${errorMessage(err)}`);
    } finally {
      set({ tunnelsLoaded: true });
    }
  },

  reorderTunnels: (oldIndex, newIndex) =>
    reorderAndPersist(
      {
        current: () => get().tunnels,
        apply: (tunnels) => set({ tunnels }),
        persist: (ids) => folderIntent("tunnel.reorder", { ids }, "store the tunnel order"),
        thing: "tunnel",
      },
      { oldIndex, newIndex }
    ),

  saveTunnel: async (config) => {
    // Create or edit: `tunnel.create` upserts. The updated list arrives as a
    // projection diff — no optimistic local mutation.
    try {
      const ack = await dispatchTunnelIntent("tunnel.create", config);
      throwIfRejected(ack, "save tunnel");
    } catch (err) {
      frontendLog("app_store", `Failed to save tunnel: ${errorMessage(err)}`);
      throw err;
    }
  },

  deleteTunnel: async (tunnelId, options) => {
    const label = quotedOr(get().tunnels.find((t) => t.id === tunnelId)?.name, "the tunnel");
    await deleteServiceWithUndo({
      ...tunnelDelete(get, tunnelId),
      undoable: options?.undoable === true,
      failed: (err, toastId) =>
        toast.failure({
          title: `Couldn't delete ${label}`,
          reason: err,
          id: toastId,
          retry: () =>
            fireAndForget(get().deleteTunnel(tunnelId, options), "retry deleting a tunnel"),
        }),
    });
  },

  deleteTunnels: async (tunnelIds) => {
    const services = tunnelIds.map((id) => tunnelDelete(get, id));
    await deleteServicesWithUndo(services, {
      nameOf: (count) => countedNouns("tunnel", count),
      testId: "tunnel-delete-undo-toast",
      failed: (err, toastId, left) => {
        const leftIds = left.map((service) => tunnelIds[services.indexOf(service)]);
        toast.failure({
          title: `Couldn't delete ${left[0].label}`,
          reason: err,
          id: toastId,
          retry: () => fireAndForget(get().deleteTunnels(leftIds), "retry deleting tunnels"),
        });
      },
    });
  },

  startTunnel: async (tunnelId) => {
    // GAP 4 (#1141): ignore a re-entrant start while a prior start for the same
    // tunnel is still in flight, so a rapid double-click can't fire a second
    // intent (spurious "already connecting/active" toast).
    if (_tunnelStartInFlight.has(tunnelId)) return;
    _tunnelStartInFlight.add(tunnelId);
    const found = get().tunnels.find((t) => t.id === tunnelId)?.name;
    const label = quotedOr(found, "the tunnel");
    // Watched from before the dispatch (#6216): the row may answer before the ack.
    watchAttempt(tunnelId, "start", get().tunnelStates[tunnelId]?.status);
    try {
      // Fire-and-forget backend intent: the ack confirms the start was accepted;
      // the connecting → connected / error transitions arrive as status diffs
      // and render on the tunnel row.
      const ack = await dispatchTunnelIntent("tunnel.start", { id: tunnelId });
      throwIfRejected(ack, "start tunnel");
      // Accepted, but NOT yet connected: the row says Starting until the
      // projected `connected`/`error` transition ends it (`resolveAttempts`).
      expireUnseen(tunnelId);
    } catch (err) {
      unwatch(tunnelId);
      frontendLog("app_store", `Failed to start tunnel: ${errorMessage(err)}`);
      showServiceFailure(get(), "tunnel", tunnelId, `Couldn't start ${label}`, {
        reason: err,
        retry: () => fireAndForget(get().startTunnel(tunnelId), "retry starting a tunnel"),
      });
      throw err;
    } finally {
      _tunnelStartInFlight.delete(tunnelId);
    }
  },

  stopTunnel: async (tunnelId) => {
    // GAP 4 (#1141): ignore a re-entrant stop while a prior stop for the same
    // tunnel is still in flight (see startTunnel).
    if (_tunnelStopInFlight.has(tunnelId)) return;
    _tunnelStopInFlight.add(tunnelId);
    const found = get().tunnels.find((t) => t.id === tunnelId)?.name;
    const label = quotedOr(found, "the tunnel");
    try {
      const ack = await dispatchTunnelIntent("tunnel.stop", { id: tunnelId });
      throwIfRejected(ack, "stop tunnel");
      // The row says Stopping; elsewhere the outcome is told (#9820).
      showServiceOutcome(get(), "tunnel", tunnelId, `Stopped ${label}`);
    } catch (err) {
      frontendLog("app_store", `Failed to stop tunnel: ${errorMessage(err)}`);
      toast.failure({
        title: `Couldn't stop ${label}`,
        reason: err,
        retry: () => fireAndForget(get().stopTunnel(tunnelId), "retry stopping a tunnel"),
      });
      throw err;
    } finally {
      _tunnelStopInFlight.delete(tunnelId);
    }
  },

  reconnectTunnel: async (tunnelId) => {
    // Force-reconnect a connected tunnel: tear it down and start it again, even
    // if the backend supervisor's liveness has not fired yet — covers a
    // stale-but-green tunnel (#1243). Guarded by the same in-flight sets as
    // start/stop so a rapid double-click cannot overlap the sequence.
    if (_tunnelStartInFlight.has(tunnelId) || _tunnelStopInFlight.has(tunnelId)) return;
    _tunnelStopInFlight.add(tunnelId);
    _tunnelStartInFlight.add(tunnelId);
    const found = get().tunnels.find((t) => t.id === tunnelId)?.name;
    const label = quotedOr(found, "the tunnel");
    watchAttempt(tunnelId, "reconnect", get().tunnelStates[tunnelId]?.status);
    try {
      const ack = await dispatchTunnelIntent("tunnel.reconnect", { id: tunnelId });
      throwIfRejected(ack, "reconnect tunnel");
      // Accepted, but the fresh handshake is not done: the projected
      // `connected`/`error` transition ends it (`resolveAttempts`).
      expireUnseen(tunnelId);
    } catch (err) {
      unwatch(tunnelId);
      frontendLog("app_store", `Failed to reconnect tunnel: ${errorMessage(err)}`);
      showServiceFailure(get(), "tunnel", tunnelId, `Couldn't reconnect ${label}`, {
        reason: err,
        retry: () => fireAndForget(get().reconnectTunnel(tunnelId), "retry reconnecting a tunnel"),
      });
      throw err;
    } finally {
      _tunnelStopInFlight.delete(tunnelId);
      _tunnelStartInFlight.delete(tunnelId);
    }
  },

  retryTunnelNow: async (tunnelId) => {
    const found = get().tunnels.find((t) => t.id === tunnelId)?.name;
    const label = quotedOr(found, "the tunnel");
    try {
      // The backend makes its next try at once when the tunnel reconnects.
      const ack = await dispatchTunnelIntent("tunnel.reconnect", { id: tunnelId });
      throwIfRejected(ack, "retry tunnel");
    } catch (err) {
      frontendLog("app_store", `Failed to retry tunnel: ${errorMessage(err)}`);
      toast.failure({
        title: `Couldn't reconnect ${label}`,
        reason: err,
        retry: () => fireAndForget(get().retryTunnelNow(tunnelId), "retry reconnecting a tunnel"),
      });
      throw err;
    }
  },

  checkTunnelsAgain: async () => {
    try {
      throwIfRejected(await dispatchTunnelIntent("tunnel.checkAgain", {}), "check tunnels");
    } catch (err) {
      frontendLog("app_store", `Failed to check tunnels: ${errorMessage(err)}`);
      toast.failure({
        title: "Couldn't check tunnels again",
        reason: err,
        retry: () => fireAndForget(get().checkTunnelsAgain(), "retry checking tunnels"),
      });
      throw err;
    }
  },

  keepTunnelRunning: async (tunnelId) => {
    try {
      const ack = await dispatchTunnelIntent("tunnel.keepRunning", { id: tunnelId });
      throwIfRejected(ack, "keep the tunnel running");
    } catch (err) {
      frontendLog("app_store", `Failed to keep a tunnel running: ${errorMessage(err)}`);
      toast.failure({
        title: "Couldn't keep the tunnel running",
        reason: err,
        retry: () =>
          fireAndForget(get().keepTunnelRunning(tunnelId), "retry keeping a tunnel running"),
      });
      throw err;
    }
  },

  startConnectionTunnels: async (connectionId) => {
    const bound = get().tunnels.filter(
      (t) => t.sshConnectionId === connectionId && t.startWithConnection === true && !t.companionOf
    );
    if (bound.length === 0) return;
    // Each start is told as a row Start's is (#9820); the backend skips active ones.
    const starting = bound
      .map((t) => ({ id: t.id, status: get().tunnelStates[t.id]?.status }))
      .filter(({ status }) => status !== "connected" && status !== "connecting");
    for (const { id, status } of starting) watchAttempt(id, "start", status);
    try {
      const ack = await dispatchTunnelIntent("tunnel.startForConnection", { connectionId });
      throwIfRejected(ack, "start connection tunnels");
      for (const { id } of starting) expireUnseen(id);
    } catch (err) {
      for (const { id } of starting) unwatch(id);
      frontendLog(
        "app_store",
        `Failed to start tunnels for connection ${connectionId}: ${errorMessage(err)}`
      );
    }
  },
});

/**
 * Session-lifecycle projection bridge of the stateless UI
 * (#2203, part of #2152 / #2139).
 *
 * Phase 4 step 1 (#2202) landed a shadow, backend-authoritative
 * `SessionLifecycleStore` served as the shared `session-lifecycle` projection
 * region, with `session.*` intents, but nothing in the UI touched it. Step 2
 * makes that store authoritative for **session status**: `appStore`'s
 * connect / connected / disconnect / dropped / reconnect / error transitions
 * dispatch `session.*` intents instead of driving the lifecycle purely locally,
 * and the backend timer driver drives the reconnect backoff loop's timing
 * (replacing the frontend `setTimeout`). The terminal overlays now render the
 * projected status directly (#2204, #2625); there are no `appStore` status twins.
 *
 * # Session identity
 *
 * The frontend's stable lifecycle key is the **tab id** — it survives a reconnect
 * even as the backend session id changes or is briefly absent, which is exactly
 * why the reconnect loop is keyed by tab id. So the bridge uses the tab id as
 * the region's opaque session key; the store treats it as an opaque string.
 *
 * # Backend-authoritative (migration flags removed, #2283)
 *
 * The cut is now unconditional: the lifecycle transitions always dispatch
 * `session.*` intents and the backend `SessionLifecycleStore` is the sole authority
 * for session status; the backend timer drives the reconnect backoff loop (#2205
 * PR-B). The migration flags (`sessionIntentsEnabled` /
 * `sessionRenderFromProjectionEnabled`) and their local-fallback branches were
 * retained through the extended-testing period, then deleted once it proved the cut
 * — the local authoritative reducers they fell back to are gone, so the off-paths
 * were dead. A `session.*` dispatch remains fire-and-forget: any failure is logged
 * (see {@link logSessionBridgeFallback}) and never throws.
 */

import {
  createTransport,
  newClientId,
  newIntentId,
  ProjectionClient,
  type Intent,
  type IntentAck,
  type OptimisticFold,
  type ProjectionCacheState,
  type Transport,
} from "@/services/transport";
import type { TerminalAutoReconnectState, TerminalExitInfo } from "@/types/terminal";
import type { SessionEndCause } from "@/types/generated/SessionEndCause";
import {
  RECONNECT_POLICY,
  initialReconnectState,
  reconnectReducer,
  type BackoffConfig,
  type ReconnectPhase,
} from "@/utils/reconnectBackoff";
import { frontendLog } from "@/utils/frontendLog";
import { makeVersionGuard } from "./bridgeVersionGuard";
import { errorMessage } from "@/utils/errorMessage";
import { clock } from "@/utils/clock";

/** The projection region id for the session-lifecycle domain (twin of the Rust
 * `SESSION_LIFECYCLE_REGION` const). Shared (Open Design Decision #4). */
export const SESSION_LIFECYCLE_REGION = "session-lifecycle";

// ── Projected shapes (twins of the Rust `SessionLifecycle` serde model) ────────

/** Coarse lifecycle status the UI renders (twin of Rust `SessionStatus`). */
export type ProjectedSessionStatus =
  | "connecting"
  | "connected"
  | "disconnected"
  | "reconnecting"
  | "failed"
  /** A genuine **authentication rejection** — wrong password/passphrase or a
   * refused key. A distinct, terminal, **non-retryable** failure: unlike
   * `failed` (a transient failure the reconnect loop may have exhausted), the same
   * credentials can never succeed, so the backend never armed a reconnect loop.
   * The frontend renders the same terminal error treatment as `failed` with
   * auth-specific wording; the user fixes credentials and manually reconnects.
   * Twin of Rust `SessionStatus::AuthFailed`. */
  | "authFailed"
  /** A resilient **agent** tab re-established its transport on reconnect, but the
   * live agent session it was attached to could not be recovered (agent
   * hard-restart / aged out / daemon died). Terminal state: the frontend renders
   * an explicit "session lost" notice + a manual "start new shell" action rather
   * than silently minting a replacement shell (#2512). Twin of Rust
   * `SessionStatus::SessionLost`. */
  | "sessionLost"
  /** The session is **alive**, but another desktop (or window) took control of it
   * (maintainer decision: single-attach — only one desktop controls a
   * session at a time). Terminal until user action: nothing auto-reconnects out of
   * it (that would ping-pong control); the overlay offers an explicit **Reclaim**
   * and no input is sent while evicted. Twin of Rust `SessionStatus::Evicted`. */
  | "evicted";

/** Why a session left `connected` (twin of Rust `EndReason`). `"normal"` is a clean
 * process exit (graceful logout / `exit 0`), folded server-side by the backend
 * `session.exited` route (#2637); the overlay's variant selection never reads this
 * field, so it is carried for faithfulness/diagnostics only. */
export type ProjectedEndReason = "user" | "unexpected" | "error" | "normal";

/** The composed auto-reconnect loop detail (twin of the ported `ReconnectState`). */
export interface ProjectedReconnect {
  phase: ReconnectPhase;
  attempt: number;
  delayMs: number;
}

/** The authoritative lifecycle record for one session (twin of Rust `SessionLifecycle`). */
export interface ProjectedSessionLifecycle {
  status: ProjectedSessionStatus;
  reconnect: ProjectedReconnect;
  endReason?: ProjectedEndReason;
  error?: string;
  /** The cause that triggered the current reconnect — the supplementary "why we
   * are reconnecting" note shown while a session is reconnecting (#2442). Twin of
   * the Rust `reconnect_error`. Distinct from `error` (the terminal failure msg). */
  reconnectError?: string;
  /** Why the last attempt of the running backoff loop failed (#5395), kept while
   * the loop waits for (and runs) the next attempt. Twin of the Rust
   * `last_attempt_error`; cleared on success, cancel, give-up and every other
   * resolution. */
  lastAttemptError?: string;
  /** The port whose serial device the reconnect loop waits for (#7111): the
   * device is not there, so the loop checks for it every second and reopens it
   * as soon as it is back. No countdown and no attempt limit while it waits.
   * Twin of the Rust `waiting_for_device`. */
  waitingForDevice?: string;
  /** The `reconnecting` loop runs on the tab's agent (#5396, #7394): an
   * agent-hosted serial session reopening its port in place, in the same
   * session. The desktop has nothing to re-drive, so it keeps the tab's
   * terminal and scrollback and waits for no resend. Twin of the Rust
   * `agent_reconnect`; absent (false) for every other tab. */
  agentReconnect?: boolean;
  /** How this session ended (#2615): the exit cause + code the disconnect overlay
   * derives its heading / subheading wording from. Twin of the Rust
   * `SessionLifecycle.exit` (`TerminalExit` — `{ reason, code }`), structurally
   * identical to the per-client `appStore.terminalExitInfo` slice it re-homes.
   * `undefined` whenever the session has not exited. */
  exit?: TerminalExitInfo;
  /** The **backend** session id the frontend should attach terminal I/O to for
   * this tab, when known (#2457). Twin of the Rust `SessionLifecycle.sessionId`
   * (`backend_session_id`). The region is keyed by the stable tab id; this
   * carries the backend session id that tab currently maps to, so a
   * backend-driven reconnect redrive (#2454) can hand the frontend the new id to
   * re-attach to without calling `create_connection`. `undefined` when there is
   * no live backend session for the tab. */
  sessionId?: string;
  /** The host refused the interactive shell but SFTP works (#4078): the session
   * stays up for the Files sidebar and editor, and the tab shows the "no shell"
   * info panel. Twin of the Rust `SessionLifecycle.files_only`, folded from the
   * backend's own detection. Omitted (`undefined`) when false. */
  filesOnly?: boolean;
  /** The session ended because its sandboxed plugin process failed (#4188):
   * crashed, stopped responding, used too much memory or sent invalid data.
   * Twin of the Rust `SessionLifecycle.plugin_exit`, folded by the backend at the
   * `terminal-exit` source; drives the plugin crash overlay. Omitted otherwise. */
  pluginExit?: PluginSessionExit;
  /** Why the session's link last ended on its own (#5831): the server closed it,
   * the network failed, it timed out or the device went away. Twin of the Rust
   * `SessionLifecycle.end_cause`. Unlike `exit` it is kept while the reconnect
   * loop runs and after it gives up; cleared by a fresh or successful connect. */
  endCause?: SessionEndCause;
}

/** Why a plugin session's sandboxed plugin process failed (#4188) — twin of the
 * Rust `PluginSessionExit`. */
export interface PluginSessionExit {
  /** The plugin's manifest id (keys the `plugin-sandbox` region). */
  pluginId: string;
  /** The plugin's display name, for the overlay subheading. */
  pluginName: string;
  /** The classified failure. */
  kind: "crashed" | "notResponding" | "outOfMemory" | "invalidData";
  /** One line for the overlay's detail box. */
  message: string;
}

/** The `session-lifecycle` region view model: `{ sessions: { <id>: … } }`. */
export interface SessionLifecycleView {
  sessions: Record<string, ProjectedSessionLifecycle>;
}

/** The `session.*` intent kinds the bridge dispatches (twins of the Rust routes). */
export type SessionIntentKind =
  | "session.connect"
  | "session.connected"
  | "session.connectFailed"
  | "session.disconnect"
  | "session.dropped"
  | "session.reconnect"
  | "session.reconnectAttempt"
  | "session.reconnectFailed"
  | "session.cancelReconnect"
  | "session.reconnectTrigger"
  | "session.exited"
  | "session.reconnectNow"
  | "session.remove";

// ── Transport + region client (lazy, mirrors the tunnel slice) ─────────────────

let transportInstance: Transport | null = null;
/** The region client once its subscription has started (its snapshot adopted). */
let regionClient: ProjectionClient | null = null;
/** The region client instance the moment it is created — before `start()`
 * resolves — so an optimistic dispatch can overlay on it synchronously (#2533).
 * Same object as {@link regionClient} once started. */
let creatingClient: ProjectionClient | null = null;
let startPromise: Promise<ProjectionClient> | null = null;

// A stable per-session client identity for dispatched intents (fan-out / audit
// only; the shared region's diff reaches every subscriber regardless of who
// dispatched it).
const clientId = newClientId();

/** Inject a transport for tests; `null` restores the lazily-created real one and
 * drops any active subscription.
 *
 * @internal Test-only hook; no production code calls it.
 */
export function setSessionTransportForTest(t: Transport | null): void {
  (regionClient ?? creatingClient)?.stop();
  regionClient = null;
  creatingClient = null;
  startPromise = null;
  transportInstance = t;
  versionGuard.reset();
}

function transport(): Transport {
  if (!transportInstance) {
    transportInstance = createTransport();
  }
  return transportInstance;
}

/** Dispatch a `session.*` intent for a session (tab) id, resolving with the ack. */
export async function dispatchSessionIntent(
  kind: SessionIntentKind,
  sessionId: string,
  error?: string
): Promise<IntentAck> {
  const payload: Record<string, unknown> = { sessionId };
  if (error !== undefined) payload.error = error;
  return transport().dispatch({ intentId: newIntentId(), kind, payload, clientId });
}

/** Fire a `session.*` intent, swallowing and logging any failure so the local
 * lifecycle path is never disrupted by a bridge hiccup (the resilience
 * fallback). Never throws.
 *
 * When the intent kind carries a synchronous-feedback requirement (it has a
 * registered {@link OPTIMISTIC_SESSION_FOLDS} entry, e.g. `session.connect`), the
 * dispatch is routed through the region client's optimistic-folding path so the
 * projected view reflects the intent immediately — closing the hot-path overlay
 * gap (#2533). Unregistered kinds dispatch without an overlay. */
export function mirrorSessionIntent(
  kind: SessionIntentKind,
  sessionId: string,
  error?: string
): void {
  const fold = OPTIMISTIC_SESSION_FOLDS[kind];
  if (fold) {
    mirrorOptimisticSessionIntent(kind, sessionId, fold, error);
    return;
  }
  void dispatchSessionIntent(kind, sessionId, error)
    .then((ack) => {
      if (ack.status === "rejected") {
        logSessionBridgeFallback(kind, new Error(ack.error?.message ?? "rejected"));
      }
    })
    .catch((err) => logSessionBridgeFallback(kind, err));
}

/** Tabs whose already-live registration (`connect` → `connected`) is in flight,
 * so a second bind before the first is acknowledged does not reset the record. */
const registeringLiveTabs = new Set<string>();

/**
 * Register a tab that opened on an **already-live** backend session (#5608):
 * the saved-credential pre-connect or an unattended connect created the session
 * before the tab existed, so the tab never runs its own `session.connect`, and
 * the region — the sole live-status and reconnect authority — would never list
 * it. Dispatches `session.connect`, then (once acknowledged, so the backend
 * applies them in order) `session.connected`. Never throws; failures are logged.
 */
export function mirrorSessionAlreadyConnected(tabId: string): void {
  if (registeringLiveTabs.has(tabId)) return;
  registeringLiveTabs.add(tabId);
  void dispatchSessionIntent("session.connect", tabId)
    .then(() => dispatchSessionIntent("session.connected", tabId))
    .then((ack) => {
      if (ack.status === "rejected") {
        logSessionBridgeFallback("session.connected", new Error(ack.error?.message ?? "rejected"));
      }
    })
    .catch((err) => logSessionBridgeFallback("session.connected", err))
    .finally(() => registeringLiveTabs.delete(tabId));
}

/**
 * Settle a terminal tab live in the region now that it is bound to a running
 * backend session (#5645). The single choke point every terminal binding passes
 * through (`setTabSessionId`): a fresh connect, a reconnect, a reattach, a tab
 * opened on a session that connected before the tab existed (the saved-credential
 * pre-connect, the agent setup terminal, a persistent-session attach) and a tab
 * moved in from another window (new tab id, the source dropped its record).
 *
 * A tab the region already lists (its own `session.connect` ran, or a reconnect
 * loop is settling) only needs `session.connected`. A tab it does not list gets
 * `session.connect` first, because the backend ignores `connected` for an
 * unknown tab — without it the tab would have no live status and no reconnect
 * after a drop. Never throws; failures are logged.
 */
export function mirrorSessionLive(tabId: string): void {
  if (currentSessionView()[tabId] !== undefined) {
    mirrorSessionIntent("session.connected", tabId);
    return;
  }
  mirrorSessionAlreadyConnected(tabId);
}

/** Dispatch a `session.exited` intent carrying the exit cause + code, resolving
 * with the ack. An async function, so a synchronous transport-build failure (a
 * non-Tauri env without a socket) surfaces as a rejected promise the caller
 * catches — never a synchronous throw. */
async function dispatchSessionExited(
  sessionId: string,
  exit: TerminalExitInfo,
  endCause: SessionEndCause | null | undefined
): Promise<IntentAck> {
  return transport().dispatch({
    intentId: newIntentId(),
    kind: "session.exited",
    payload: { sessionId, reason: exit.reason, code: exit.code, endCause: endCause ?? null },
    clientId,
  });
}

/** Fire a `session.exited` intent recording how a terminal session ended (#2615):
 * the exit cause + code the disconnect overlay derives its wording from, folded
 * onto the shared `session-lifecycle` region. A pure-metadata write (it does not
 * touch the coarse lifecycle status). Swallows and logs any failure so the local
 * exit path is never disrupted by a bridge hiccup; never throws. */
export function mirrorSessionExited(
  sessionId: string,
  exit: TerminalExitInfo,
  endCause?: SessionEndCause | null
): void {
  // Route through the optimistic path (#2621) so the region-derived mount gate
  // ({@link regionExited}) flips synchronously — a clean exit fires no status
  // intent, so `exit` is the only signal and it must not wait for the async diff.
  let client: ProjectionClient;
  try {
    client = sessionRegionClient();
  } catch (err) {
    // No transport (non-Tauri without a socket): fall back to a plain dispatch
    // (which will itself no-op/log), preserving the pre-cut resilience contract.
    void dispatchSessionExited(sessionId, exit, endCause)
      .then((ack) => {
        if (ack.status === "rejected") {
          logSessionBridgeFallback("session.exited", new Error(ack.error?.message ?? "rejected"));
        }
      })
      .catch((e) => logSessionBridgeFallback("session.exited", e));
    logSessionBridgeFallback("session.exited", err);
    return;
  }
  void ensureSessionSubscribed().catch((err) => logSessionBridgeFallback("subscribe", err));
  const intent: Intent = {
    intentId: newIntentId(),
    kind: "session.exited",
    payload: { sessionId, reason: exit.reason, code: exit.code, endCause: endCause ?? null },
    clientId,
  };
  const overlay: OptimisticFold = (view) =>
    sessionExitedFold(
      (view ?? { sessions: {} }) as SessionLifecycleView,
      sessionId,
      exit,
      endCause ?? undefined
    );
  void client
    .dispatchOptimistic(intent, overlay)
    .then((ack) => {
      if (ack.status === "rejected") {
        logSessionBridgeFallback("session.exited", new Error(ack.error?.message ?? "rejected"));
      }
    })
    .catch((err) => logSessionBridgeFallback("session.exited", err));
}

// ── Optimistic client-side folding (#2533) ─────────────────────────────────────
//
// A dispatching client applies its own `session.*` intent to the local
// projection view synchronously, so the projected read is gap-free — closing the
// hot-path window appStore's synchronous `terminalConnecting` write covers today
// (removed by #2205 PR-B / #2283). ProjectionClient owns the general overlay +
// version-gated reconcile machinery; this file supplies the faithful per-intent
// transform (the client-side twin of the Rust `SessionLifecycleStore` reducer).
// Only the `connecting`-feedback intents are folded — the rest dispatch without
// an overlay, keeping the blast radius minimal.

/** The projected lifecycle for a session entering its initial connect — the twin
 * of the Rust `SessionLifecycle::connecting()` serialisation (every `Option`
 * field is skipped, so only `status` + `reconnect` are present). */
function projectedConnecting(): ProjectedSessionLifecycle {
  return { status: "connecting", reconnect: { ...initialReconnectState } };
}

/** A session-intent optimistic transform: `(view, sessionId, error) => view`,
 * pure and immutable (never mutates the shared baseline). */
type SessionOptimisticFold = (
  view: SessionLifecycleView,
  sessionId: string,
  error: string | undefined
) => SessionLifecycleView;

/**
 * Intents that carry a synchronous-feedback requirement, folded optimistically.
 *
 * `session.connect` sets the tab's lifecycle to `connecting`, matching
 * `SessionLifecycleStore::connect` (a fresh connect resets any prior record) —
 * so the "Connecting…" overlay is gap-free the instant the intent is dispatched,
 * with no local `terminalConnecting` write. Extend this map to add
 * `file-browser` / `layout`-style folds; unregistered kinds dispatch without an
 * overlay (the minimal blast radius on the already-inverted domains).
 */
const OPTIMISTIC_SESSION_FOLDS: Partial<Record<SessionIntentKind, SessionOptimisticFold>> = {
  "session.connect": (view, sessionId) => ({
    ...view,
    sessions: { ...view.sessions, [sessionId]: projectedConnecting() },
  }),
  // A genuine drop that arms the resilient-reconnect loop (#2205 PR-B): surface
  // `reconnecting` synchronously (gap-free) so the disconnect overlay + tab dot
  // switch off the connected state the instant the drop is folded, with no local
  // `terminalReconnectingTabs` write. Twin of the Rust
  // `SessionLifecycleStore::reconnect` fold — feed the engine a `Drop` (idle /
  // connected → `Waiting`, arming the first backoff window; a mid-loop drop is a
  // no-op), force `status = reconnecting`, and clear the stale re-attach id
  // (`sessionId`), end reason and reconnect-trigger cause. The backend redrive is
  // the sole reconnect driver from here — the authoritative diff reconciles the
  // jittered backoff delay this optimistic overlay estimated.
  "session.reconnect": (view, sessionId) => {
    const prev = view.sessions[sessionId];
    // Twin of the Rust guard (#4459): the loop never starts from a user end, an
    // auth failure or a lost session — only an explicit Reconnect leaves those.
    if (
      (prev?.status === "disconnected" && prev.endReason === "user") ||
      prev?.status === "authFailed" ||
      prev?.status === "sessionLost"
    ) {
      return view;
    }
    const reconnect = reconnectReducer(
      prev?.reconnect ?? initialReconnectState,
      "drop",
      RECONNECT_POLICY
    );
    return {
      ...view,
      sessions: {
        ...view.sessions,
        [sessionId]: { status: "reconnecting", reconnect },
      },
    };
  },
  // The transient agent-transport-break reconnecting fold is no longer a client
  // intent: `agent_io_task` folds the `session-lifecycle` region at the backend
  // source (#2556), so there is no optimistic client mirror for it here.
  //
  // ── Exit folds (#2621, PR-B of #2612/#2564) ─────────────────────────────────
  // Re-homing the overlay **mount** gate off the synchronous `terminalExitedTabs`
  // slice onto the region needs the exit transitions to surface synchronously too,
  // else the terminal would flash live between the sync `setTerminalExited` call
  // and the async status diff. Each fold mirrors its Rust `SessionLifecycleStore`
  // twin for the rendered fields (status + preserved `exit`); non-rendered fields
  // reconcile invisibly against the authoritative diff (as `session.reconnect`'s
  // estimated backoff already does).
  //
  // A user kill is a graceful `session.disconnect` → idle `disconnected`, reason
  // `user`. Preserves the `exit` the preceding `session.exited` fold recorded (the
  // Rust `disconnect` does not clear it), so the overlay keeps its killed wording.
  "session.disconnect": (view, sessionId) => {
    const prev = view.sessions[sessionId];
    return {
      ...view,
      sessions: {
        ...view.sessions,
        [sessionId]: {
          status: "disconnected",
          reconnect: { ...initialReconnectState },
          endReason: "user",
          ...(prev?.exit !== undefined ? { exit: prev.exit } : {}),
        },
      },
    };
  },
  // A terminal, non-resilient drop → idle `disconnected`, reason `unexpected`,
  // carrying the drop error. Preserves the recorded `exit` (Rust `dropped` leaves
  // it) so the dropped wording is gap-free.
  "session.dropped": (view, sessionId, error) => {
    const prev = view.sessions[sessionId];
    return {
      ...view,
      sessions: {
        ...view.sessions,
        [sessionId]: {
          status: "disconnected",
          reconnect: { ...initialReconnectState },
          endReason: "unexpected",
          ...(error !== undefined ? { error } : {}),
          ...(prev?.exit !== undefined ? { exit: prev.exit } : {}),
        },
      },
    };
  },
  // A failed (re)connect → terminal `failed`, reason `error`, carrying the message
  // the "Reconnect failed" / connect-error overlay surfaces.
  "session.connectFailed": (view, sessionId, error) => {
    const prev = view.sessions[sessionId];
    return {
      ...view,
      sessions: {
        ...view.sessions,
        [sessionId]: {
          status: "failed",
          reconnect: { ...initialReconnectState },
          endReason: "error",
          ...(error !== undefined ? { error } : {}),
          ...(prev?.exit !== undefined ? { exit: prev.exit } : {}),
        },
      },
    };
  },
};

/** The optimistic overlay for a `session.exited` metadata write (#2621): fold the
 * exit cause onto the session's record so the region-derived {@link regionExited}
 * mount gate flips synchronously (a *clean* process exit fires no status intent —
 * `exit` alone is what marks it ended). Preserves the rest of the record; creates a
 * `connected` shell if the session had no prior entry (mirrors the Rust lazy
 * `set_exit`). */
function sessionExitedFold(
  view: SessionLifecycleView,
  sessionId: string,
  exit: TerminalExitInfo,
  endCause: SessionEndCause | undefined
): SessionLifecycleView {
  const prev = view.sessions[sessionId] ?? projectedConnected();
  // A drop on a running reconnect loop is the drop that armed it (#6567): it is
  // not recorded, so a reconnecting tab never reads as exited. Twin of the Rust
  // `SessionLifecycleStore::set_exit` guard.
  if (exit.reason === "dropped" && reconnectLoopRunning(prev)) return view;
  // The link's end cause sits beside `exit` (#5831), as on the Rust record.
  const { endCause: _stale, ...rest } = prev;
  const next: ProjectedSessionLifecycle = endCause
    ? { ...rest, exit, endCause }
    : { ...rest, exit };
  return {
    ...view,
    sessions: { ...view.sessions, [sessionId]: next },
  };
}

/** Whether the desktop's own reconnect loop runs for a session: it is
 * reconnecting with a backoff window waiting or an attempt in flight. An agent
 * transport break also shows `reconnecting`, but keeps the loop idle (#2556). */
function reconnectLoopRunning(projected: ProjectedSessionLifecycle): boolean {
  return (
    projected.status === "reconnecting" &&
    (projected.reconnect.phase === "waiting" || projected.reconnect.phase === "connecting")
  );
}

/** The projected lifecycle for a session that has a live entry but whose status is
 * otherwise unknown — the lazy shell the Rust `set_exit` creates via
 * `SessionLifecycle::connecting` then leaves `connected`-equivalent for the exit
 * metadata. Only the `exit` field is rendered off it. */
function projectedConnected(): ProjectedSessionLifecycle {
  return { status: "connected", reconnect: { ...initialReconnectState } };
}

/** Dispatch a folded `session.*` intent through the region client so its overlay
 * is applied to the projected view synchronously, then reconciled against the
 * authoritative diff. Never throws (the resilience contract). */
function mirrorOptimisticSessionIntent(
  kind: SessionIntentKind,
  sessionId: string,
  fold: SessionOptimisticFold,
  error?: string
): void {
  let client: ProjectionClient;
  try {
    client = sessionRegionClient();
  } catch (err) {
    // No transport (e.g. non-Tauri without a socket): the optimistic overlay is
    // a hot-path nicety, never a correctness requirement — the plain dispatch
    // path would swallow the same failure. Log and skip.
    logSessionBridgeFallback(kind, err);
    return;
  }

  // Ensure the region is subscribed so the authoritative diff arrives to
  // reconcile (prune) the overlay; a subscribe failure is logged and does not
  // strand the overlay — a later resync/snapshot reconciles it.
  void ensureSessionSubscribed().catch((err) => logSessionBridgeFallback("subscribe", err));

  const payload: Record<string, unknown> = { sessionId };
  if (error !== undefined) payload.error = error;
  const intent: Intent = { intentId: newIntentId(), kind, payload, clientId };

  const overlay: OptimisticFold = (view) =>
    fold((view ?? { sessions: {} }) as SessionLifecycleView, sessionId, error);

  void client
    .dispatchOptimistic(intent, overlay)
    .then((ack) => {
      if (ack.status === "rejected") {
        logSessionBridgeFallback(kind, new Error(ack.error?.message ?? "rejected"));
      }
    })
    .catch((err) => logSessionBridgeFallback(kind, err));
}

/** A change listener for the reconciled `sessions` view: `(next, prev)`. */
export type SessionViewListener = (
  next: Record<string, ProjectedSessionLifecycle>,
  prev: Record<string, ProjectedSessionLifecycle>
) => void;

const viewListeners = new Set<SessionViewListener>();
let lastSessions: Record<string, ProjectedSessionLifecycle> = {};
// The monotonic region-version guard for `lastSessions`: a projected view
// strictly older than the last applied is a stale, out-of-order delivery and is
// ignored, so it can never clobber a newer view. Equal versions still apply, so the
// optimistic overlays this bridge re-emits at the current region version (the
// gap-free reconnect feedback) are never suppressed.
const versionGuard = makeVersionGuard();

/**
 * Register a reconcile listener, invoked with the projected `sessions` map (and
 * the previous one) on every diff. Returns an unsubscribe. Idempotent
 * subscription: the region client is started on first use.
 */
export function onSessionView(listener: SessionViewListener): () => void {
  viewListeners.add(listener);
  return () => viewListeners.delete(listener);
}

/** Commit a projected `session-lifecycle` view (at its region `version`) and fan the
 * reconciled `sessions` map (and the previous one) to listeners — unless it is stale
 * (a version strictly older than the last applied). On today's substrate versions
 * arrive monotonically so the guard never drops a valid update — it only adds
 * out-of-order protection; an optimistic overlay re-emitted at the same version
 * still commits. */
function commitSessionView(view: Partial<SessionLifecycleView>, version: number): void {
  if (!versionGuard.shouldApply(version)) return;
  const next = view.sessions ?? {};
  const prev = lastSessions;
  lastSessions = next;
  for (const listener of viewListeners) {
    try {
      listener(next, prev);
    } catch (err) {
      logSessionBridgeFallback("reconcile", err);
    }
  }
}

/** Fan a region-client change out to the {@link onSessionView} listeners as the
 * reconciled `sessions` map (and the previous one). */
function fanOutSessionView(state: ProjectionCacheState): void {
  commitSessionView((state.view ?? {}) as Partial<SessionLifecycleView>, state.version);
}

/**
 * Test-only: synchronously commit a projected view at an explicit region `version`
 * through the same guarded path a real diff takes, so a test can drive the
 * stale-drop / apply behaviour without a transport double. Never call from
 * production code.
 *
 * @internal Test-only hook; no production code calls it.
 */
export function __emitSessionViewForTest(view: SessionLifecycleView, version: number): void {
  commitSessionView(view, version);
}

/**
 * The region client instance, created (and its change fan-out registered) on
 * first use — **synchronously**, before its subscription has started — so an
 * optimistic dispatch can overlay on it at once (#2533). Returns the started
 * {@link regionClient} once available, else the {@link creatingClient}. Throws
 * only if the transport itself cannot be built (non-Tauri without a socket).
 */
function sessionRegionClient(): ProjectionClient {
  if (regionClient) return regionClient;
  if (!creatingClient) {
    creatingClient = new ProjectionClient(transport(), SESSION_LIFECYCLE_REGION);
    creatingClient.onChange(fanOutSessionView);
  }
  return creatingClient;
}

/**
 * Ensure the `session-lifecycle` region client is subscribed so projected diffs
 * are received and fanned out to the {@link onSessionView} listeners. Idempotent
 * and de-duplicated across concurrent callers; a transport/subscribe failure is
 * logged and rethrown so the caller can handle it as a resilience event.
 */
export function ensureSessionSubscribed(): Promise<ProjectionClient> {
  if (regionClient) return Promise.resolve(regionClient);
  if (!startPromise) {
    const client = sessionRegionClient();
    startPromise = client
      .start()
      .then(() => {
        regionClient = client;
        return client;
      })
      .catch((err) => {
        startPromise = null;
        logSessionBridgeFallback("subscribe", err);
        throw err;
      });
  }
  return startPromise;
}

/**
 * Drop the region subscription (tests / re-init).
 *
 * @internal Test-only hook; no production code calls it.
 */
export function stopSessionSubscription(): void {
  (regionClient ?? creatingClient)?.stop();
  regionClient = null;
  creatingClient = null;
  startPromise = null;
  lastSessions = {};
  versionGuard.reset();
}

// ── Await a version, then read the reconciled lifecycle (parity helper) ─────────

function awaitVersion(client: ProjectionClient, version: number, timeoutMs = 4000): Promise<void> {
  if (client.state.version >= version) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = clock.setTimeout(() => {
      unsubscribe();
      reject(new Error(`session region did not reach version ${version} in time`));
    }, timeoutMs);
    const unsubscribe = client.onChange((state) => {
      if (state.version >= version) {
        clock.clearTimeout(timer);
        unsubscribe();
        resolve();
      }
    });
  });
}

/**
 * Dispatch a `session.*` intent and resolve with the resulting projected
 * lifecycle for that session — the authoritative status after the transition.
 * Subscribes, awaits the produced version, and reads the reconciled view. Used by
 * parity tests to assert the intent path reproduces the expected transition.
 *
 * @throws on a rejected intent (surfaced to the caller as a resilience event)
 *
 * @internal Parity tests drive session intents through it.
 */
export async function runSessionIntent(
  kind: SessionIntentKind,
  sessionId: string,
  error?: string
): Promise<ProjectedSessionLifecycle | undefined> {
  const client = await ensureSessionSubscribed();
  const ack = await dispatchSessionIntent(kind, sessionId, error);
  if (ack.status === "rejected") {
    throw new Error(ack.error?.message ?? `session intent ${kind} rejected`);
  }
  const produced = ack.produced?.find((p) => p.region === SESSION_LIFECYCLE_REGION);
  if (produced) {
    await awaitVersion(client, produced.version);
  }
  const view = client.state.view as SessionLifecycleView | undefined;
  return view?.sessions?.[sessionId];
}

// ── Projected status → overlay display record ───────────────────────────────────

/** The backoff schedule the display mapping reports (the shared policy). */
const displayBackoff: BackoffConfig = RECONNECT_POLICY;

/**
 * Map a projected lifecycle to the {@link TerminalAutoReconnectState} display
 * record the overlay renders, or `null` when no loop is active (idle / connected /
 * gaveup). Only the `waiting` / `connecting` phases produce a record.
 *
 * `now` and `onReconnectCommand` are injected: `nextAttemptAt` is derived from
 * `now + delayMs`, and the optional on-reconnect command is echoed from the tab's
 * connection config by the caller.
 */
export function projectedToAutoReconnect(
  projected: ProjectedSessionLifecycle,
  now: number,
  onReconnectCommand?: string
): TerminalAutoReconnectState | null {
  const { phase, attempt, delayMs } = projected.reconnect;
  const cmd = onReconnectCommand ? { onReconnectCommand } : {};
  const reason = projected.lastAttemptError ? { lastAttemptError: projected.lastAttemptError } : {};
  if (phase === "waiting") {
    const device = projected.waitingForDevice
      ? { waitingForDevice: projected.waitingForDevice }
      : {};
    return {
      phase: "waiting",
      attempt,
      maxAttempts: displayBackoff.maxAttempts,
      delayMs,
      nextAttemptAt: now + delayMs,
      ...cmd,
      ...reason,
      ...device,
    };
  }
  if (phase === "connecting") {
    return {
      phase: "connecting",
      attempt,
      maxAttempts: displayBackoff.maxAttempts,
      delayMs: 0,
      nextAttemptAt: 0,
      ...cmd,
      ...reason,
    };
  }
  return null;
}

// ── Effective auto-reconnect display record (#2204) ────────────────────────────

/**
 * The auto-reconnect display record the disconnect overlay renders, sourced
 * **purely** from the projected `session-lifecycle` region — the single source of
 * truth for the reconnect loop since the `appStore` engine was removed (#2205
 * PR-B). Delegates to {@link projectedToAutoReconnect}: the loop numbers (phase /
 * attempt / backoff delay / max attempts) come from the region, and the two
 * per-client presentation values the region does not carry are injected by the
 * caller — the wall-clock `nextAttemptAt` anchor (`now`, fixed once per attempt so
 * the countdown does not re-anchor per render) and the on-reconnect command
 * (read from the tab's connection config).
 *
 * `undefined` when no loop is active for the tab (idle / connected / gaveup).
 */
export function effectiveAutoReconnect(
  projected: ProjectedSessionLifecycle | undefined,
  now: number,
  onReconnectCommand?: string
): TerminalAutoReconnectState | undefined {
  if (!projected) return undefined;
  return projectedToAutoReconnect(projected, now, onReconnectCommand) ?? undefined;
}

// ── Status / disconnect-error fields (#2205) ────────────────────────────────────
//
// The terminal lifecycle *readers* — the overlays, the tab-strip status dot, the
// split-panel overlay gates and Open Connections — source their status
// (connecting / reconnecting / failed) and disconnect error **purely** from the
// projected `session-lifecycle` region. The per-client `appStore` status slices
// (`terminalConnecting`, `terminalReconnectingTabs`, `terminalDisconnectErrors`)
// and the `driveAutoReconnect` engine were removed once the region became the sole
// authority (#2205 PR-B); the backend folds every lifecycle edge at the source, so
// each `effective*` reader below is a thin projection of the region view.

/** The last-known reconciled `session-lifecycle` view (the `sessions` map), for a
 * consumer seeding before its first diff arrives. */
export function currentSessionView(): Record<string, ProjectedSessionLifecycle> {
  return lastSessions;
}

/** The terminal outcome of a backend-driven **agent** reconnect wait (#2476). */
export type BackendAgentReconnectOutcome =
  /** The redrive re-established the transport and published a fresh backend
   * session id — re-attach terminal I/O to it. */
  | { kind: "reattach"; sessionId: string }
  /** The backend park/retry loop exhausted / the session was folded terminal —
   * settle the tab as disconnected (never fall through to the client engine). */
  | { kind: "giveup"; error?: string }
  /** The transport was re-established but the live agent session could not be
   * recovered (#2512): the tab folds to the explicit session-lost notice with a
   * manual "start new shell" action — never a silent replacement shell. */
  | { kind: "sessionLost"; error?: string }
  /** Another desktop took the session over mid-reconnect: the tab rests
   * in the explicit `evicted` state awaiting a user Reclaim — drive nothing. */
  | { kind: "evicted" }
  /** The effect was torn down (`isCanceled`) — abandon the wait, drive nothing. */
  | { kind: "canceled" };

/**
 * Wait for the terminal outcome of a **backend-driven agent reconnect** (#2476),
 * reading the projected `session-lifecycle` region keyed by tab id.
 *
 * This is the crux of the double-drive fix: a wait that timed out and fell
 * through to a client redrive would, for an **agent** tab, re-enter a
 * non-idempotent client agent engine (`connectRemoteAgent` + park + bounded
 * spawn retries) and double-drive the very transport the backend redrive is
 * re-establishing. A prolonged agent drop (the backend park/retry running for
 * minutes) would make that fall-through the common case, not an edge.
 *
 * So this wait instead **stays deferred to the backend loop for as long as the
 * loop is active**, resolving only on a genuine terminal outcome:
 *  - a fresh (non-excluded) `sessionId` appears  ⇒ `reattach` (success),
 *  - `reconnect.phase === "gaveup"` or `status === "failed"`  ⇒ `giveup`
 *    (the backend exhausted its retries),
 *  - `status === "disconnected"` (the loop was cancelled/stopped server-side)
 *    ⇒ `giveup` (settle the tab; no error banner),
 *  - `signal` aborts (the effect torn down)  ⇒ `canceled`.
 *
 * There is deliberately **no short fall-through timeout** — the tab is never
 * stranded because the backend always reaches one of the terminal states above
 * (success, exhausted-give-up, or user cancel, each folded into the region), and
 * the `signal`'s `abort` event frees the promise the instant the effect unmounts.
 */
export function waitForBackendAgentReconnectOutcome(
  tabId: string,
  excludeSessionId: string | null | undefined,
  signal: AbortSignal
): Promise<BackendAgentReconnectOutcome> {
  const acceptId = (id: string | undefined): id is string =>
    !!id && !(excludeSessionId != null && id === excludeSessionId);

  const classify = (
    life: ProjectedSessionLifecycle | undefined
  ): BackendAgentReconnectOutcome | null => {
    if (!life) return null;
    // Success takes precedence: a fresh backend session id means the transport is
    // back, even if a stale phase field has not yet been recomputed.
    if (acceptId(life.sessionId)) return { kind: "reattach", sessionId: life.sessionId };
    // The transport came back but the live agent session was unrecoverable
    // (#2512): a distinct terminal outcome from a plain give-up — the frontend
    // renders the explicit session-lost notice, never a silent new shell.
    if (life.status === "sessionLost") return { kind: "sessionLost", error: life.error };
    // Taken over by another desktop: terminal until the user reclaims.
    if (life.status === "evicted") return { kind: "evicted" };
    if (
      life.reconnect.phase === "gaveup" ||
      life.status === "failed" ||
      // An auth rejection is terminal + non-retryable: the backend stopped
      // the loop, so the wait settles as a give-up (never falls through to retry).
      life.status === "authFailed"
    ) {
      return { kind: "giveup", error: life.error };
    }
    if (life.status === "disconnected") return { kind: "giveup" };
    return null;
  };

  return new Promise<BackendAgentReconnectOutcome>((resolve) => {
    let settled = false;
    const cleanups: Array<() => void> = [];
    const finish = (value: BackendAgentReconnectOutcome) => {
      if (settled) return;
      settled = true;
      for (const c of cleanups) c();
      resolve(value);
    };

    // Register the listener before the fast-path read so no diff in between is lost.
    cleanups.push(
      onSessionView((next) => {
        const outcome = classify(next[tabId]);
        if (outcome) finish(outcome);
      })
    );

    // A subscribe failure leaves nothing to source the outcome — settle as
    // give-up rather than hang, so the tab is never stranded.
    ensureSessionSubscribed().catch((err) => {
      logSessionBridgeFallback("subscribe", err);
      finish({ kind: "giveup" });
    });

    const immediate = classify(currentSessionView()[tabId]);
    if (immediate) {
      finish(immediate);
      return;
    }
    if (signal.aborted) {
      finish({ kind: "canceled" });
      return;
    }

    // No fall-through timeout: wait across the whole backend loop. Cancel on the
    // effect teardown by listening for the AbortSignal's `abort` event rather
    // than polling — the promise frees on the event itself, with no leaked timer.
    const onAbort = () => finish({ kind: "canceled" });
    signal.addEventListener("abort", onAbort);
    cleanups.push(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * Whether the tab's session was **taken over** by another desktop/window
 * (single-attach): the projected status is the sticky `evicted` state. Drives the
 * "Taken over" overlay + Reclaim and gates terminal input off.
 */
export function effectiveEvicted(projected: ProjectedSessionLifecycle | undefined): boolean {
  return projected?.status === "evicted";
}

/** Effective `tabId → true` map of evicted tabs, for the list consumers. */
export function effectiveEvictedMap(
  view: Record<string, ProjectedSessionLifecycle>
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [id, life] of Object.entries(view)) {
    if (effectiveEvicted(life)) out[id] = true;
  }
  return out;
}

/**
 * Whether terminal input for `tabId` must be dropped because another desktop
 * controls the session. Reads the live projected region.
 */
export function isTabEvicted(tabId: string): boolean {
  return effectiveEvicted(currentSessionView()[tabId]);
}

/**
 * Effective `terminalConnecting[tabId]` for rendering: `true` when the projected
 * status is `connecting` (the region is the sole authority, #2205 PR-B).
 */
export function effectiveConnecting(projected: ProjectedSessionLifecycle | undefined): boolean {
  return projected?.status === "connecting";
}

/**
 * Effective `terminalReconnectingTabs[tabId]` for rendering: `true` when the
 * projected status is `reconnecting` (the region is the sole authority, #2205 PR-B).
 */
export function effectiveReconnecting(projected: ProjectedSessionLifecycle | undefined): boolean {
  return projected?.status === "reconnecting";
}

/**
 * Effective `terminalDisconnectErrors[tabId]` for rendering (#2625): the projected
 * failed-(re)connect error, sourced purely from the region — `projected.error`
 * when the status is `failed`, otherwise `undefined`. The per-client
 * `terminalDisconnectErrors` slice was deleted once the region became the sole
 * authority: an initial-connect failure folds `session.connectFailed` → `failed`,
 * and a backend reconnect give-up folds `reconnectFailed` → `failed`/`gaveup`
 * server-side, so the error is always region-carried.
 */
export function effectiveDisconnectError(
  projected: ProjectedSessionLifecycle | undefined
): string | undefined {
  // Both terminal failure states surface their error through the same overlay
  // treatment: `failed` (transient exhausted / initial-connect error) and the
  // distinct non-retryable `authFailed`.
  return projected?.status === "failed" || projected?.status === "authFailed"
    ? projected.error
    : undefined;
}

/**
 * Whether the projected session is in the terminal, non-retryable auth-rejection
 * state: the overlay shows the same terminal error treatment as `failed`
 * but with auth-specific wording ("Authentication failed — check credentials").
 */
export function effectiveAuthFailed(projected: ProjectedSessionLifecycle | undefined): boolean {
  return projected?.status === "authFailed";
}

/**
 * Effective `terminalReconnectTriggerErrors[tabId]` for rendering (#2442): the
 * projected `reconnectError`, sourced purely from the region (`undefined` ⇒ no
 * error). The region is the sole authority (#2205 PR-B).
 *
 * Unlike the status-keyed readers above, this reads the region's `reconnectError`
 * field directly rather than off a status: the reconnect-trigger cause is written
 * by its own `session.reconnectTrigger` intent and is meaningful alongside the
 * agent-managed reconnecting phase (which the region does not itself model as a
 * status). The disconnect overlay only surfaces it inside the reconnecting variant.
 */
export function effectiveReconnectTriggerError(
  projected: ProjectedSessionLifecycle | undefined
): string | undefined {
  return projected?.reconnectError;
}

/**
 * Why a projected session's sandboxed plugin process failed (#4188), while the
 * session is ended (`undefined` for a live or reconnecting session, so a stale
 * cause never shows over a restarted tab).
 */
export function effectivePluginExit(
  projected: ProjectedSessionLifecycle | undefined
): PluginSessionExit | undefined {
  if (!projected?.pluginExit) return undefined;
  return projected.status === "disconnected" || projected.status === "failed"
    ? projected.pluginExit
    : undefined;
}

/**
 * Whether a projected session is **files-only** (#4078): the host refused the
 * shell but SFTP works, so the tab shows the "no shell" info panel instead of a
 * terminal. Only a live session counts — once it ended (any non-`connected`
 * status or a recorded exit) the normal disconnect treatment takes over.
 */
export function effectiveFilesOnly(projected: ProjectedSessionLifecycle | undefined): boolean {
  return (
    projected?.filesOnly === true &&
    projected.status === "connected" &&
    projected.exit === undefined
  );
}

/**
 * Effective `terminalExitInfo[tabId]` for rendering (#2625): the projected exit
 * cause, sourced purely from the region's `exit` metadata (`undefined` ⇒ no exit
 * recorded). The disconnect overlay reads this to branch its heading / subheading.
 *
 * The per-client `terminalExitInfo` slice was deleted once the region became the
 * sole authority: every classified exit folds `session.exited` (the optimistic
 * fold {@link OPTIMISTIC_SESSION_FOLDS} records `exit` synchronously), so the
 * region always carries the cause the moment the overlay mounts.
 */
export function effectiveExitInfo(
  projected: ProjectedSessionLifecycle | undefined
): TerminalExitInfo | undefined {
  return projected?.exit;
}

/**
 * Whether a projected session has **exited** (#2621, PR-B of #2612/#2564): the
 * disconnect-overlay + view-mode **mount** gate, re-homed off the per-client
 * `appStore.terminalExitedTabs` slice onto the shared `session-lifecycle` region.
 *
 * A session is exited when the region shows it in one of the terminal-ended
 * statuses — `disconnected` (user kill / non-resilient drop / cancelled loop),
 * `failed` (initial-connect error / reconnect give-up), `authFailed` (a terminal
 * non-retryable auth rejection) or `sessionLost` (#2512) —
 * **or** when only the pure-metadata `session.exited` fired (a *clean* process exit
 * dispatches no status intent, so the region keeps its live `status` and records
 * the end solely as `exit`). A `reconnecting` session is deliberately **not**
 * exited: the overlay mounts through the reconnecting/auto-reconnect-waiting gate
 * instead, matching the pre-cut path where `terminalExitedTabs` was cleared the
 * moment the resilient reconnect began (`reconnectTerminal`).
 */
export function regionExited(projected: ProjectedSessionLifecycle | undefined): boolean {
  if (!projected) return false;
  return (
    projected.status === "disconnected" ||
    projected.status === "failed" ||
    projected.status === "authFailed" ||
    projected.status === "sessionLost" ||
    projected.exit !== undefined
  );
}

/**
 * Whether a projected session shows a session-end strip whose primary action
 * Enter runs (#5955): it ended with a recorded exit, or every reconnect
 * attempt failed (#8496), and no reconnect runs or loops, it was not lost or
 * taken over, its sign-in was not rejected and its plugin did not crash.
 * Enter in its terminal then runs the strip's Restart / Reconnect / Retry, as
 * the strip's hint says.
 */
export function sessionEndStripUp(projected: ProjectedSessionLifecycle | undefined): boolean {
  if (!projected) return false;
  // The give-up strip retries on Enter (#8496); a rejected sign-in's strip
  // leads with Update credentials, so Enter does nothing there.
  const failed = projected.status === "failed" && projected.error !== undefined;
  if (projected.exit === undefined && !failed) return false;
  return (
    !effectiveConnecting(projected) &&
    !effectiveReconnecting(projected) &&
    (failed || effectiveDisconnectError(projected) === undefined) &&
    projected.status !== "sessionLost" &&
    !effectiveEvicted(projected) &&
    effectivePluginExit(projected) === undefined &&
    effectiveAutoReconnect(projected, 0) === undefined
  );
}

/**
 * Effective `terminalExitedTabs[tabId]` for the overlay/view-mode **mount** gate
 * (#2625): the region-derived {@link regionExited} predicate, sourced purely from
 * the region now the per-client `terminalExitedTabs` slice is deleted. The
 * optimistic exit folds ({@link OPTIMISTIC_SESSION_FOLDS}) record the terminal
 * status / `exit` synchronously, so the gate flips the instant a session ends.
 */
export function effectiveExited(projected: ProjectedSessionLifecycle | undefined): boolean {
  return regionExited(projected);
}

/**
 * Effective `terminalExitedTabs` map for the list consumers (the tab-strip status
 * dot {@link import("@/utils/tabStatus").deriveTabStatus}, the close-confirmation
 * live-session count {@link import("@/utils/tabLiveSession").tabHasLiveSession}):
 * every region-exited key, sourced purely from the region now the per-client
 * `terminalExitedTabs` slice is deleted (#2625).
 */
export function effectiveExitedMap(
  view: Record<string, ProjectedSessionLifecycle>
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [id, life] of Object.entries(view)) {
    if (regionExited(life)) out[id] = true;
  }
  return out;
}

/**
 * Effective `terminalConnecting` map for the list consumers (the tab-strip status
 * dot, Open Connections, the split-panel overlay gates): each `true` key sourced
 * through {@link effectiveConnecting} against the projected view. Byte-identical to
 * `local` — the gate only ever sources a key the local map already carries.
 */
export function effectiveConnectingMap(
  view: Record<string, ProjectedSessionLifecycle>
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [id, life] of Object.entries(view)) {
    if (effectiveConnecting(life)) out[id] = true;
  }
  return out;
}

/** Effective `terminalReconnectingTabs` map, sourced through {@link effectiveReconnecting}. */
export function effectiveReconnectingMap(
  view: Record<string, ProjectedSessionLifecycle>
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [id, life] of Object.entries(view)) {
    if (effectiveReconnecting(life)) out[id] = true;
  }
  return out;
}

/**
 * The `tabId → port` map of tabs whose reconnect loop waits for their unplugged
 * serial device (#7111, #9390): the condition the reconnect strip shows its
 * device wait for ({@link projectedToAutoReconnect}: a reconnecting session
 * whose loop waits), so the tab mark says "Waiting for <device>" with it.
 */
export function effectiveWaitingForDeviceMap(
  view: Record<string, ProjectedSessionLifecycle>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, life] of Object.entries(view)) {
    if (
      effectiveReconnecting(life) &&
      life.reconnect.phase === "waiting" &&
      life.waitingForDevice
    ) {
      out[id] = life.waitingForDevice;
    }
  }
  return out;
}

/** Effective `terminalDisconnectErrors` map (#2625), sourced purely from the
 * region through {@link effectiveDisconnectError} — a key per `failed` session
 * carrying its error. */
export function effectiveDisconnectErrorMap(
  view: Record<string, ProjectedSessionLifecycle>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, life] of Object.entries(view)) {
    const eff = effectiveDisconnectError(life);
    if (eff !== undefined) out[id] = eff;
  }
  return out;
}

/** Log a session-region write failure so the resilience recovery is visible in the LogViewer. */
export function logSessionBridgeFallback(kind: string, err: unknown): void {
  const message = errorMessage(err);
  frontendLog("session_bridge", `${kind} region write failed: ${message}`);
}

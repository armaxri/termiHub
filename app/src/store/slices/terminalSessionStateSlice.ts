import { StateCreator } from "zustand";

import type { AppState } from "../appStore";
import { collectLiveTabs, omitKey } from "../layoutHelpers";
import {
  dropMayReconnect,
  isResilientReconnectTabId,
  ABORTED_CONNECT_MESSAGE,
} from "../reconnectHelpers";
import { monitorKeyForTab } from "../tabQueries";
import type { TerminalExitInfo } from "@/types/terminal";
import type { SessionEndCause } from "@/types/generated/SessionEndCause";
import type { RefusedHostKey } from "@/types/generated/RefusedHostKey";
import type { JumpHostFailure } from "@/types/generated/JumpHostFailure";
import {
  cancelConnecting as apiCancelConnecting,
  closeTerminal as apiCloseTerminal,
  detachPersistentTab as apiDetachPersistentTab,
} from "@/services/api";
import { notifyWorkflowSessionExited } from "../workflowSessionTriggers";
import {
  CONNECT_PROMPT_GRACE_MS,
  CONNECT_PROMPT_LIMIT_MS,
  connectTimeoutMessage,
  connectTimeoutMs,
  type ConnectTimeoutKind,
} from "@/utils/connectTimeout";
import type { ConnectionErrorKind } from "@/utils/connectionErrorHints";
import { errorMessage } from "@/utils/errorMessage";
import { parsePromptOwner } from "@/utils/promptOwner";
import { frontendError, frontendLog } from "@/utils/frontendLog";
import {
  currentSessionView,
  mirrorSessionExited,
  mirrorSessionIntent,
} from "@/store/sessionBridge";
import { currentMonitorsView } from "@/store/systemMonitorBridge";
import { clock } from "@/utils/clock";

/**
 * A per-tab wall-clock deadline for a timed pre-connect state. Stored so the
 * connect/waiting timeout survives an overlay remount (tab drag, split re-key):
 * the deadline is set once on entry and the overlay only reads it, so
 * unmounting/remounting the overlay can never restart the countdown (#1263).
 */
export type ConnectDeadline = {
  kind: ConnectTimeoutKind;
  at: number;
  /**
   * While one of this connect's own SSH prompts is open (#5243): when the
   * pause began, and the open prompts' ids. The deadline does not tick while
   * paused; on resume `at` moves out by the time spent paused.
   */
  pausedAt?: number;
  pausedBy?: string[];
};

/**
 * When the timer for `deadline` should fire (#5243). Running: at `at`. Paused
 * for a prompt: the prompt may take up to {@link CONNECT_PROMPT_LIMIT_MS} (the
 * backend's own prompt bound) on top of the time that was left, plus a grace so
 * the backend's typed prompt timeout wins — a prompt can never hang a tab.
 */
export function connectDeadlineFiresAt(deadline: ConnectDeadline): number {
  return deadline.pausedAt === undefined
    ? deadline.at
    : deadline.at + CONNECT_PROMPT_LIMIT_MS + CONNECT_PROMPT_GRACE_MS;
}

/**
 * Arm the connect deadline for `tabId`, idempotently: if a deadline for the
 * same kind already exists it is kept (so re-entering the state — or the
 * overlay remounting and the effect re-running — does not push the deadline
 * out). A different kind (connecting -> waiting-for-agent) arms a fresh one.
 */
function armConnectDeadline(
  deadlines: Record<string, ConnectDeadline>,
  tabId: string,
  kind: ConnectTimeoutKind
): Record<string, ConnectDeadline> {
  const current = deadlines[tabId];
  if (current && current.kind === kind) return deadlines;
  return { ...deadlines, [tabId]: { kind, at: clock.now() + connectTimeoutMs(kind) } };
}

/**
 * Per-tab terminal session-state slice (appStore god-module
 * split via #2881): the runtime-only per-tab connect state — spawn errors and
 * their typed kinds (#3752), retry counters, connect deadlines (#1263),
 * auto-retry counts and waiting-for-agent parking — plus the session-disconnect /
 * reconnect actions (exit folding, intentional kills, view mode, reattach,
 * reconnect prompt, give-up / session-lost settling, fresh shell). The
 * exited / exit-info / disconnect-error view-state itself lives in the shared
 * `session-lifecycle` region (#2625); these actions mirror `session.*` intents.
 *
 * Extracted verbatim from the monolithic root store as a behavior-preserving
 * Zustand slice — every action still receives the shared `set`/`get` typed
 * against the full {@link AppState}, so the public store shape and behavior are
 * unchanged. The tab-open seeding and close-tab cleanup of these maps stay in the
 * root store (tabs/layout domain), as do the restore-cohort actions
 * (`beginRestoreCohort` / `settleRestoreTab` / `reconnectFailedRestoreTabs`), which
 * these actions call through `get()`. `reclaimSession` also stays in the root store:
 * the takeover audit (#3395) pins the only takeover-attach call site to
 * `appStore.ts`.
 */
export interface TerminalSessionStateSlice {
  // Per-tab terminal spawn errors (runtime-only, cleared on retry or tab close)
  terminalSpawnErrors: Record<string, string>;
  /**
   * Per-tab typed failure kind of the spawn error, from the backend's
   * locale-independent error code. The overlay selects its hint from
   * this and the backend family — never from the message text. Absent = `other`.
   */
  terminalSpawnErrorKinds: Record<string, ConnectionErrorKind>;
  /**
   * Per-tab host key the failed connect refused because known_hosts marks it
   * revoked (#7859), from the backend's structured error details: the failure
   * screen shows and copies it. Travels with the error, like the kind.
   */
  terminalRefusedHostKeys: Record<string, RefusedHostKey>;
  /**
   * Per-tab sign-in methods an SSH server said it accepts when it did not
   * accept the connection's method (#8842), from the backend's structured
   * error details: the failure screen names them. Travels with the error.
   */
  terminalAuthAcceptedMethods: Record<string, readonly string[]>;
  /**
   * Per-tab jump host of the chain the failed connect stopped at (#8925), from
   * the backend's structured error details: the failure screen names the hop
   * and Edit connection goes to its field. Travels with the error.
   */
  terminalJumpHostFailures: Record<string, JumpHostFailure>;
  terminalRetryCounters: Record<string, number>;
  /**
   * Per-tab wall-clock deadline (epoch ms + kind) for the active timed
   * pre-connect state. Set on entry to `Connecting` / `WaitingForAgent` and
   * cleared on every exit; the overlay reads it so the timeout survives a
   * remount instead of restarting the countdown (#1263).
   */
  terminalConnectDeadline: Record<string, ConnectDeadline>;
  setTerminalSpawnError: (
    tabId: string,
    error: string | null,
    kind?: ConnectionErrorKind,
    refusedHostKey?: RefusedHostKey,
    acceptedAuthMethods?: readonly string[],
    jumpHost?: JumpHostFailure
  ) => void;
  retryTerminalSpawn: (tabId: string) => void;
  /**
   * Tabs whose next connect starts their stopped Docker container before
   * attaching (#6993). Set by {@link startContainerAndConnect}; the connect
   * sends it as the one-shot `startStoppedContainer` setting and clears it
   * once the session is up. While set, a still-stopped container means the
   * start itself failed. A plain Retry clears it. Runtime-only.
   */
  terminalStartContainerOnConnect: Record<string, boolean>;
  /**
   * "Start container and connect" on a stopped container's failure screen
   * (#6993): retry the connect, asking the backend to start the container.
   */
  startContainerAndConnect: (tabId: string) => void;
  setTerminalConnecting: (tabId: string, connecting: boolean) => void;
  /** Auto-retry attempt count for agent sessions (> 0 = actively auto-retrying). */
  terminalAutoRetryCount: Record<string, number>;
  /**
   * Epoch ms the next agent first-connect retry starts (#5397), while its
   * shared-policy backoff window is open; absent while an attempt is in flight.
   */
  terminalAutoRetryNextAt: Record<string, number>;
  /** Tab is parked waiting for its parent agent to connect; value = agentId. */
  terminalWaitingForAgent: Record<string, string>;
  /**
   * Set the agent first-connect retry count (`0` clears it). `nextAttemptAt`
   * (epoch ms) marks an open backoff window for the countdown; omit it while
   * the attempt runs.
   */
  setTerminalAutoRetrying: (tabId: string, count: number, nextAttemptAt?: number) => void;
  setTerminalWaitingForAgent: (tabId: string, agentId: string | null) => void;
  /**
   * Client-side timeout for a pre-connect state. Transitions the tab to Failed
   * with a contextual hint, but only if it is still in the given state — a
   * stale timer that fires after the tab connected or was woken is a no-op.
   */
  failTerminalConnectTimeout: (tabId: string, kind: ConnectTimeoutKind) => void;
  /**
   * User-initiated abort of an in-flight connect (from the connecting, waiting,
   * or auto-retry overlay). Transitions the tab to a retryable Failed state and
   * keeps the tab open — distinct from Cancel, which closes the tab (#1128).
   */
  abortTerminalConnect: (tabId: string) => void;
  /**
   * An SSH prompt (host-key trust, keyboard-interactive) opened (#5243). When
   * `owner` is the connect id of a tab's current connect attempt, that tab's
   * `Connecting` deadline pauses until {@link resumeConnectDeadlineForPrompt}.
   * A prompt of any other connect (another tab, an older attempt, a tunnel, no
   * owner) leaves every deadline alone.
   */
  pauseConnectDeadlineForPrompt: (promptId: string, owner: string | null | undefined) => void;
  /**
   * The prompt `promptId` closed — answered, cancelled or withdrawn (#5243).
   * Once a paused tab has no open prompt left, its deadline resumes, pushed out
   * by the time spent paused. Unknown ids are a no-op.
   */
  resumeConnectDeadlineForPrompt: (promptId: string) => void;
  /**
   * The connect of `tabId` reported progress on a step that may legitimately
   * outlast the connect timeout, like a Docker image pull (#6994): re-arm its
   * `Connecting` deadline to a full timeout from now. A step that stops
   * reporting still times out. Never shortens a deadline; a paused or absent
   * one is left alone.
   */
  extendConnectDeadline: (tabId: string) => void;
  /**
   * A direct connect attempt failed (#5081): fold the session-lifecycle region
   * out of `connecting`. The backend folds only an initial attempt's failure, so
   * without this a failed **retry** left the overlay on "Connecting…" forever.
   */
  settleFailedConnect: (tabId: string, error: string) => void;

  // Per-tab terminal session disconnects (runtime-only, cleared on reconnect, dismiss, or tab close).
  // The exited / exit-info / disconnect-error view-state now lives purely in the shared
  // `session-lifecycle` region (#2625) — read via `useProjectedSessionLifecycle` / the
  // `effective*` helpers in `sessionBridge`; no per-client `appStore` twin.
  /**
   * Tabs whose next reconnect must start a **fresh** session rather than
   * re-attach to a retained one (#2512). Set by {@link startFreshShellForTab} when
   * the user picks "start new shell" on the session-lost notice: the reconnect
   * effect consumes the flag and skips the backend re-attach / persistent-restart
   * branches, going straight to a fresh `create_connection`. Runtime-only,
   * one-shot (consumed by the effect).
   */
  terminalForceFreshReconnect: Record<string, boolean>;
  /**
   * Session IDs the user explicitly killed (e.g. from the Open Connections panel).
   * Consumed by the exit handler so a user kill is classified as `killed` rather
   * than an unexpected disconnect (#1121).
   */
  intentionallyKilledSessions: Record<string, boolean>;
  /** True when the disconnect overlay was dismissed — session is dead but user is browsing scrollback. */
  terminalViewMode: Record<string, boolean>;
  /**
   * Tabs whose agent-side reconnect the user stopped (#7622). The Stop closes
   * the agent session, whose exit reads as a user kill; this one-shot mark keeps
   * that exit from jumping to view mode, so the tab shows the same "Session
   * ended" strip as an SSH or telnet tab whose reconnect was stopped.
   */
  terminalReconnectStopped: Record<string, boolean>;
  /** True while cached scrollback is being fetched and written after a persistent session reattach. */
  terminalReattaching: Record<string, boolean>;
  /**
   * Mark a tab's session as exited. Pass `info` to record the exit code and
   * cause so the overlay can branch its wording; a `killed` reason additionally
   * drops the tab straight into view mode so no disconnect overlay appears (#1121).
   * `endCause` is the backend's verdict on why the link ended; an agent's
   * `device_gone` (#5783) ends the tab without a reconnect.
   */
  setTerminalExited: (
    tabId: string,
    info?: TerminalExitInfo,
    endCause?: SessionEndCause | null
  ) => void;
  /**
   * Tabs that ended because the user disconnected or shut down their agent
   * (#4309). Runtime-only presentation state: the view-mode banner reads it to
   * say the *agent* was disconnected. Cleared on reconnect and tab close.
   */
  terminalAgentDisconnected: Record<string, boolean>;
  /**
   * End a tab because the user disconnected or shut down its agent (#4309): a
   * user end (`killed` → region `disconnected`, reason `user`), never a drop, so
   * no reconnect loop is armed. The tab stays on the view-mode banner with a
   * manual Reconnect, which re-establishes the agent and resumes the tab's session
   * if the agent still runs it, or else starts a new one (#5953).
   */
  setTerminalAgentDisconnected: (tabId: string) => void;
  /** Tag a session as intentionally killed by the user (e.g. Open Connections) (#1121). */
  markSessionKilled: (sessionId: string) => void;
  /** Return whether a session was intentionally killed, clearing the flag (#1121). */
  consumeSessionKilled: (sessionId: string) => boolean;
  setTerminalDisconnectWithError: (tabId: string, error: string) => void;
  /**
   * Settle a backend-driven agent reconnect (#2476) that the **backend** gave up
   * on. The backend redrive owns the reconnect outcome, so when its park/retry
   * loop exhausts (folds
   * `reconnectFailed` → `Failed`/`gaveup` in the region), the frontend must
   * reflect that terminal state directly rather than routing through the client
   * reconnect reducer (whose local attempt counter is not the authority here).
   * Clears the loop record + every in-flight connect flag and shows the disconnect
   * overlay with the give-up error, WITHOUT re-mirroring any `session.*` intent
   * (the backend already folded the give-up — mirroring would be a redundant,
   * possibly divergent, second signal).
   */
  settleBackendReconnectGaveUp: (tabId: string, error: string) => void;

  /**
   * Settle a resilient agent tab into the terminal **session-lost** state (#2512):
   * the backend re-established the transport on reconnect but the live agent
   * session could not be recovered, so it folded `session.sessionLost` into the
   * region. This reflects that locally — clearing the loop record + every in-flight
   * connect flag and marking the tab exited so the disconnect overlay mounts and
   * renders the projected session-lost notice (its "start new shell" action). Does
   * NOT set a disconnect error (the notice sources its message from the region) and
   * does NOT re-mirror any `session.*` intent (the backend already folded it).
   */
  settleSessionLost: (tabId: string) => void;

  /**
   * Start a fresh shell for a tab from the session-lost notice (#2512): arm the
   * one-shot {@link terminalForceFreshReconnect} flag and drive a reconnect, so the
   * effect creates a brand-new session (an explicit `create_connection`) instead of
   * attempting to re-attach the unrecoverable one.
   */
  startFreshShellForTab: (tabId: string) => void;
  setTerminalReattaching: (tabId: string, reattaching: boolean) => void;
  /** Dismiss the disconnect overlay into "view mode": scrollback is preserved, a thin banner shows. */
  dismissTerminalDisconnect: (tabId: string) => void;
  /**
   * Explicit user "Disconnect": drop a tab's live backend connection but
   * leave the tab open in a reconnectable state — distinct from {@link closeTab},
   * which tears the tab down and discards its scrollback. Reuses the intentional-
   * kill path ({@link markSessionKilled} + close), so the terminal-exit handler
   * folds it as a user disconnect (view mode + Reconnect banner) rather than an
   * unexpected drop. No-op when the tab has no live session.
   */
  disconnectTerminal: (tabId: string) => void;
  reconnectTerminal: (tabId: string) => void;

  /**
   * Stop (give up) the resilient-reconnect loop for a tab (#1962 / #2205 PR-B) —
   * the Cancel affordance and the exhausted-attempts path. Folds the region out of
   * reconnecting (`session.cancelReconnect`) — the backend is the sole reconnect
   * authority — and leaves the tab in the standard "disconnected" overlay so the
   * user can manually reconnect or browse scrollback. `error`, when given, shows
   * the "Reconnect failed" overlay variant with that message. No-op when the region
   * shows no active reconnect for the tab.
   */
  cancelAutoReconnect: (tabId: string, error?: string) => void;
  /**
   * Retry now (#5831): run the waiting attempt of a tab's resilient-reconnect
   * loop at once instead of at the end of its backoff window
   * (`session.reconnectNow`). The backend owns the loop, so this only asks it to
   * collapse the window; a no-op when the region shows no running loop.
   */
  retryAutoReconnectNow: (tabId: string) => void;
}

/**
 * End the tab's in-flight connect attempt (#5081): cancel its backend handshake
 * (the attempt's id is `${tabId}:${retryCount}`, as `Terminal.tsx` builds it)
 * and fold the session-lifecycle region out of `connecting`. Without both, an
 * aborted or timed-out attempt kept running and the overlay — which shows
 * "Connecting…" while the region says so — never reached a final state.
 * Skipped while the backend redrive owns a reconnect loop.
 */
function endConnectAttempt(tabId: string, retryCount: number, error: string): void {
  const connectId = `${tabId}:${retryCount}`;
  const failed = (err: unknown) =>
    frontendLog("disconnect", `cancel connect ${connectId} failed: ${errorMessage(err)}`);
  try {
    // Unknown ids (nothing in flight) are a backend no-op.
    void apiCancelConnecting(connectId).catch(failed);
  } catch (err) {
    failed(err);
  }
  if (currentSessionView()[tabId]?.status === "connecting") {
    mirrorSessionIntent("session.connectFailed", tabId, error);
  }
}

export const createTerminalSessionStateSlice: StateCreator<
  AppState,
  [],
  [],
  TerminalSessionStateSlice
> = (set, get) => ({
  // Per-tab terminal spawn errors (runtime-only)
  terminalSpawnErrors: {},
  terminalSpawnErrorKinds: {},
  terminalRefusedHostKeys: {},
  terminalAuthAcceptedMethods: {},
  terminalJumpHostFailures: {},
  terminalRetryCounters: {},
  terminalConnectDeadline: {},
  terminalStartContainerOnConnect: {},
  terminalAutoRetryCount: {},
  terminalAutoRetryNextAt: {},
  terminalWaitingForAgent: {},
  setTerminalSpawnError: (tabId, error, kind, refusedHostKey, acceptedAuthMethods, jumpHost) => {
    // #2205 PR-B: the resilient-reconnect loop is owned by the backend redrive,
    // so a spawn error here is a plain error write — the client no longer feeds a
    // failed attempt into a local `driveAutoReconnect` engine. A genuine drop that
    // should reconnect is folded into the region by `setTerminalExited`.
    set((state) => ({
      terminalSpawnErrors:
        error === null
          ? omitKey(state.terminalSpawnErrors, tabId)
          : { ...state.terminalSpawnErrors, [tabId]: error },
      // The kind always travels with the error it classifies, so a stale kind
      // can never label a later, unclassified error.
      terminalSpawnErrorKinds:
        error === null || kind === undefined || kind === "other"
          ? omitKey(state.terminalSpawnErrorKinds, tabId)
          : { ...state.terminalSpawnErrorKinds, [tabId]: kind },
      // Likewise the refused key: never left over from an earlier error.
      terminalRefusedHostKeys:
        error === null || refusedHostKey === undefined
          ? omitKey(state.terminalRefusedHostKeys, tabId)
          : { ...state.terminalRefusedHostKeys, [tabId]: refusedHostKey },
      // And the accepted sign-in methods (#8842).
      terminalAuthAcceptedMethods:
        error === null || acceptedAuthMethods === undefined
          ? omitKey(state.terminalAuthAcceptedMethods, tabId)
          : { ...state.terminalAuthAcceptedMethods, [tabId]: acceptedAuthMethods },
      // And the jump host it failed at (#8925).
      terminalJumpHostFailures:
        error === null || jumpHost === undefined
          ? omitKey(state.terminalJumpHostFailures, tabId)
          : { ...state.terminalJumpHostFailures, [tabId]: jumpHost },
    }));
  },
  retryTerminalSpawn: (tabId) =>
    set((state) => ({
      terminalSpawnErrors: omitKey(state.terminalSpawnErrors, tabId),
      terminalSpawnErrorKinds: omitKey(state.terminalSpawnErrorKinds, tabId),
      terminalRefusedHostKeys: omitKey(state.terminalRefusedHostKeys, tabId),
      terminalAuthAcceptedMethods: omitKey(state.terminalAuthAcceptedMethods, tabId),
      terminalJumpHostFailures: omitKey(state.terminalJumpHostFailures, tabId),
      terminalAutoRetryCount: omitKey(state.terminalAutoRetryCount, tabId),
      terminalAutoRetryNextAt: omitKey(state.terminalAutoRetryNextAt, tabId),
      terminalWaitingForAgent: omitKey(state.terminalWaitingForAgent, tabId),
      terminalConnectDeadline: omitKey(state.terminalConnectDeadline, tabId),
      terminalStartContainerOnConnect: omitKey(state.terminalStartContainerOnConnect, tabId),
      terminalRetryCounters: {
        ...state.terminalRetryCounters,
        [tabId]: (state.terminalRetryCounters[tabId] ?? 0) + 1,
      },
    })),
  startContainerAndConnect: (tabId) => {
    // The retry clears the flag, so arm it after: both writes land before the
    // connect effect re-runs and reads it.
    get().retryTerminalSpawn(tabId);
    set((state) => ({
      terminalStartContainerOnConnect: {
        ...state.terminalStartContainerOnConnect,
        [tabId]: true,
      },
    }));
  },
  setTerminalConnecting: (tabId, connecting) => {
    // Session-intents cut (#2203): an initial connect entering "Connecting…" is
    // `session.connect` (a fresh connect resets any stale record). Skipped while
    // the region shows the tab reconnecting — that loop's `connecting` phase is
    // driven by the backend redrive (`session.reconnectAttempt`), and a fresh
    // `session.connect` would reset it (#2205 PR-B). The projected `connecting`
    // status now drives the overlay directly, so there is no local field to write
    // — only the wall-clock connect deadline is armed here.
    if (connecting && currentSessionView()[tabId]?.status !== "reconnecting") {
      mirrorSessionIntent("session.connect", tabId);
    }
    set((state) => ({
      terminalConnectDeadline: connecting
        ? armConnectDeadline(state.terminalConnectDeadline, tabId, "connecting")
        : omitKey(state.terminalConnectDeadline, tabId),
    }));
  },
  setTerminalAutoRetrying: (tabId, count, nextAttemptAt) =>
    set((state) => ({
      terminalConnectDeadline: omitKey(state.terminalConnectDeadline, tabId),
      terminalAutoRetryCount:
        count === 0
          ? omitKey(state.terminalAutoRetryCount, tabId)
          : { ...state.terminalAutoRetryCount, [tabId]: count },
      terminalAutoRetryNextAt:
        count === 0 || nextAttemptAt === undefined
          ? omitKey(state.terminalAutoRetryNextAt, tabId)
          : { ...state.terminalAutoRetryNextAt, [tabId]: nextAttemptAt },
    })),
  setTerminalWaitingForAgent: (tabId, agentId) =>
    set((state) => ({
      terminalWaitingForAgent:
        agentId === null
          ? omitKey(state.terminalWaitingForAgent, tabId)
          : { ...state.terminalWaitingForAgent, [tabId]: agentId },
      terminalConnectDeadline:
        agentId === null
          ? omitKey(state.terminalConnectDeadline, tabId)
          : armConnectDeadline(state.terminalConnectDeadline, tabId, "waiting-for-agent"),
    })),
  failTerminalConnectTimeout: (tabId, kind) =>
    set((state) => {
      // Guard against stale timers: only fail the tab if it is still in the
      // state the timeout was armed for. A connect that succeeded, an agent
      // that came online, or a cancelled tab all clear the relevant flag
      // first, making this a no-op.
      const deadline = state.terminalConnectDeadline[tabId];
      const stillArmed =
        kind === "waiting-for-agent"
          ? state.terminalWaitingForAgent[tabId] !== undefined
          : deadline?.kind === "connecting";
      if (!stillArmed) {
        return {};
      }
      // A connect waiting on its own prompt only times out once the prompt's
      // own bound is spent (#5243); an earlier, stale timer is a no-op.
      if (deadline?.pausedAt !== undefined && clock.now() < connectDeadlineFiresAt(deadline)) {
        return {};
      }
      frontendLog(
        "disconnect",
        `connect timeout (${kind}) for tab=${tabId} — transitioning to Failed`
      );
      if (kind === "connecting") {
        endConnectAttempt(
          tabId,
          state.terminalRetryCounters[tabId] ?? 0,
          connectTimeoutMessage(kind)
        );
      }
      return {
        terminalWaitingForAgent: omitKey(state.terminalWaitingForAgent, tabId),
        terminalConnectDeadline: omitKey(state.terminalConnectDeadline, tabId),
        terminalAutoRetryCount: omitKey(state.terminalAutoRetryCount, tabId),
        terminalAutoRetryNextAt: omitKey(state.terminalAutoRetryNextAt, tabId),
        terminalSpawnErrors: {
          ...state.terminalSpawnErrors,
          [tabId]: connectTimeoutMessage(kind),
        },
        // A connect that outlived its deadline is a timeout of the tab's own
        // backend; waiting on the parent agent is not, so it stays unhinted.
        terminalSpawnErrorKinds:
          kind === "connecting"
            ? { ...state.terminalSpawnErrorKinds, [tabId]: "timeout" as const }
            : omitKey(state.terminalSpawnErrorKinds, tabId),
        terminalRefusedHostKeys: omitKey(state.terminalRefusedHostKeys, tabId),
        terminalAuthAcceptedMethods: omitKey(state.terminalAuthAcceptedMethods, tabId),
        terminalJumpHostFailures: omitKey(state.terminalJumpHostFailures, tabId),
      };
    }),
  abortTerminalConnect: (tabId) =>
    set((state) => {
      frontendLog(
        "disconnect",
        `connect aborted by user for tab=${tabId} — transitioning to Failed`
      );
      endConnectAttempt(tabId, state.terminalRetryCounters[tabId] ?? 0, ABORTED_CONNECT_MESSAGE);
      // Clear every in-flight pre-connect flag and land on a retryable Failed
      // state (spawn error set) so the overlay shows Retry and the tab stays
      // open. Distinct from closeTab, which tears the tab down entirely.
      return {
        terminalWaitingForAgent: omitKey(state.terminalWaitingForAgent, tabId),
        terminalConnectDeadline: omitKey(state.terminalConnectDeadline, tabId),
        terminalAutoRetryCount: omitKey(state.terminalAutoRetryCount, tabId),
        terminalAutoRetryNextAt: omitKey(state.terminalAutoRetryNextAt, tabId),
        terminalSpawnErrors: {
          ...state.terminalSpawnErrors,
          [tabId]: ABORTED_CONNECT_MESSAGE,
        },
        terminalSpawnErrorKinds: omitKey(state.terminalSpawnErrorKinds, tabId),
        terminalRefusedHostKeys: omitKey(state.terminalRefusedHostKeys, tabId),
        terminalAuthAcceptedMethods: omitKey(state.terminalAuthAcceptedMethods, tabId),
        terminalJumpHostFailures: omitKey(state.terminalJumpHostFailures, tabId),
      };
    }),

  pauseConnectDeadlineForPrompt: (promptId, owner) =>
    set((state) => {
      const parsed = owner ? parsePromptOwner(owner) : null;
      if (!parsed) return {};
      const { tabId, attempt } = parsed;
      const deadline = state.terminalConnectDeadline[tabId];
      // Only the tab's current connect attempt pauses its own deadline.
      if (deadline?.kind !== "connecting") return {};
      if ((state.terminalRetryCounters[tabId] ?? 0) !== attempt) return {};
      const pausedBy = deadline.pausedBy ?? [];
      if (pausedBy.includes(promptId)) return {};
      return {
        terminalConnectDeadline: {
          ...state.terminalConnectDeadline,
          [tabId]: {
            ...deadline,
            pausedAt: deadline.pausedAt ?? clock.now(),
            pausedBy: [...pausedBy, promptId],
          },
        },
      };
    }),
  resumeConnectDeadlineForPrompt: (promptId) =>
    set((state) => {
      const entry = Object.entries(state.terminalConnectDeadline).find(([, d]) =>
        d.pausedBy?.includes(promptId)
      );
      if (!entry) return {};
      const [tabId, deadline] = entry;
      const pausedBy = (deadline.pausedBy ?? []).filter((id) => id !== promptId);
      const next: ConnectDeadline =
        pausedBy.length > 0
          ? { ...deadline, pausedBy }
          : {
              kind: deadline.kind,
              at: deadline.at + Math.max(0, clock.now() - (deadline.pausedAt ?? clock.now())),
            };
      return {
        terminalConnectDeadline: { ...state.terminalConnectDeadline, [tabId]: next },
      };
    }),

  extendConnectDeadline: (tabId) =>
    set((state) => {
      const deadline = state.terminalConnectDeadline[tabId];
      if (deadline?.kind !== "connecting" || deadline.pausedAt !== undefined) return {};
      const at = clock.now() + connectTimeoutMs("connecting");
      if (at <= deadline.at) return {};
      return {
        terminalConnectDeadline: { ...state.terminalConnectDeadline, [tabId]: { ...deadline, at } },
      };
    }),

  settleFailedConnect: (tabId, error) => {
    if (currentSessionView()[tabId]?.status === "connecting") {
      mirrorSessionIntent("session.connectFailed", tabId, error);
    }
  },

  // Per-tab terminal session disconnects (runtime-only). The exited / exit-info
  // / disconnect-error view-state now lives purely in the shared
  // `session-lifecycle` region (#2625); no per-client `appStore` twin.
  terminalForceFreshReconnect: {},
  intentionallyKilledSessions: {},
  terminalViewMode: {},
  terminalReconnectStopped: {},
  terminalReattaching: {},
  setTerminalExited: (tabId, info, endCause) => {
    // A user-initiated kill goes straight to view mode: the session is dead
    // and scrollback is preserved, but no "unexpected disconnect" overlay is
    // shown for something the user asked for (#1121). The close behind a
    // stopped agent reconnect is no such kill: its tab keeps the end strip the
    // Stop showed (#7622).
    if (info?.reason === "killed") {
      set((state) =>
        state.terminalReconnectStopped[tabId]
          ? { terminalReconnectStopped: omitKey(state.terminalReconnectStopped, tabId) }
          : { terminalViewMode: { ...state.terminalViewMode, [tabId]: true } }
      );
    }
    // Stop monitoring the dying tab's host — its stats are no longer updated
    // and the overlay hides the terminal anyway. Other hosts keep monitoring.
    const deadKey = monitorKeyForTab(collectLiveTabs(get()).find((t) => t.id === tabId));
    if (deadKey && currentMonitorsView().monitors[deadKey]) {
      get().disconnectMonitoring(deadKey);
    }
    // Fold the exit **cause** onto the shared `session-lifecycle` region so the
    // disconnect overlay can derive its heading/subheading wording from the
    // region — the sole authority now the `terminalExitInfo` slice is deleted
    // (#2625). A pure-metadata `session.exited` write — it does not touch the
    // coarse lifecycle status the status intents below drive. Also makes
    // `regionExited` true (exit != null), which mounts the overlay for a clean
    // exit (which dispatches no status intent). Only fires when the exit was
    // classified (a bare `setTerminalExited(tabId)` with no info records nothing).
    if (info) {
      mirrorSessionExited(tabId, info, endCause);
      // On-disconnect workflow triggers (#3791): a drop or a user close.
      notifyWorkflowSessionExited({ get, set }, tabId, info.reason);
    }
    // Fold the exit into the shared `session-lifecycle` region — the sole
    // reconnect authority (#2205 PR-B):
    //  - a user kill is a graceful `session.disconnect`;
    //  - a lost link (no exit code) on a resilient tab that opted in arms the
    //    backend redrive via `session.reconnect` (region → reconnecting; the
    //    backend drives the backoff loop and re-establishes the transport). Only
    //    a lost link qualifies — a clean exit, a user kill or a process that
    //    exited with a code (an agent-hosted shell the user ended, #5742) never
    //    reconnects, nor does a serial device an agent gave up on (#5783);
    //  - any other unexpected drop is a terminal `session.dropped`.
    if (info?.reason === "killed") {
      mirrorSessionIntent("session.disconnect", tabId);
    } else if (info?.reason === "dropped") {
      const tab = collectLiveTabs(get()).find((t) => t.id === tabId);
      if (info.code === null && dropMayReconnect(tab, endCause)) {
        mirrorSessionIntent("session.reconnect", tabId);
      } else {
        mirrorSessionIntent("session.dropped", tabId);
      }
    }
  },
  terminalAgentDisconnected: {},
  setTerminalAgentDisconnected: (tabId) => {
    get().setTerminalExited(tabId, { code: null, reason: "killed" });
    set((state) => ({
      terminalAgentDisconnected: { ...state.terminalAgentDisconnected, [tabId]: true },
    }));
  },
  markSessionKilled: (sessionId) =>
    set((state) => ({
      intentionallyKilledSessions: {
        ...state.intentionallyKilledSessions,
        [sessionId]: true,
      },
    })),
  consumeSessionKilled: (sessionId) => {
    const wasKilled = !!get().intentionallyKilledSessions[sessionId];
    if (wasKilled) {
      set((state) => ({
        intentionallyKilledSessions: omitKey(state.intentionallyKilledSessions, sessionId),
      }));
    }
    return wasKilled;
  },
  setTerminalDisconnectWithError: (tabId, error) => {
    // Session-intents cut (#2203): a failed (re)connect is a terminal
    // `session.connectFailed` — the sole record of the exit + error now the
    // per-client `terminalExitedTabs` / `terminalDisconnectErrors` slices are
    // deleted (#2625). The fold lands the region on `failed` + `error`, so
    // `regionExited` mounts the overlay and `effectiveDisconnectError` renders the
    // message. Skipped while the region shows the tab reconnecting — the backend
    // redrive owns that loop's outcome and folds the give-up (`reconnectFailed` →
    // `failed`) itself (#2205 PR-B), so a client `connectFailed` would be a
    // divergent second signal.
    if (currentSessionView()[tabId]?.status !== "reconnecting") {
      mirrorSessionIntent("session.connectFailed", tabId, error);
    }
    // A failed (re)connect settles this tab as failed in any in-flight
    // restore/launch cohort so the aggregate summary reflects it (#1146).
    get().settleRestoreTab(tabId, "failed");
    const deadKey = monitorKeyForTab(collectLiveTabs(get()).find((t) => t.id === tabId));
    if (deadKey && currentMonitorsView().monitors[deadKey]) {
      get().disconnectMonitoring(deadKey);
    }
  },
  settleBackendReconnectGaveUp: (tabId, _error) => {
    // The backend already folded the give-up (region → Failed/gaveup with the
    // error) — that fold is now the sole record: `regionExited` mounts the
    // overlay and `effectiveDisconnectError` renders the message, so no
    // `terminalExitedTabs` / `terminalDisconnectErrors` write (and no use of the
    // `error` arg) is needed here (#2625).
    // Still clear every in-flight connect flag (deadline / waiting / auto-retry /
    // spawn-error) — those stay per-client (not region-covered) — so no competing
    // overlay lingers over the give-up state.
    set((state) => ({
      terminalConnectDeadline: omitKey(state.terminalConnectDeadline, tabId),
      terminalWaitingForAgent: omitKey(state.terminalWaitingForAgent, tabId),
      terminalAutoRetryCount: omitKey(state.terminalAutoRetryCount, tabId),
      terminalAutoRetryNextAt: omitKey(state.terminalAutoRetryNextAt, tabId),
      terminalSpawnErrors: omitKey(state.terminalSpawnErrors, tabId),
    }));
    get().settleRestoreTab(tabId, "failed");
    const deadKey = monitorKeyForTab(collectLiveTabs(get()).find((t) => t.id === tabId));
    if (deadKey && currentMonitorsView().monitors[deadKey]) {
      get().disconnectMonitoring(deadKey);
    }
  },

  settleSessionLost: (tabId) => {
    // The backend folded `session.sessionLost` into the region (the live agent
    // session was unrecoverable), landing status `SessionLost` — `regionExited`
    // is true for it, so the disconnect overlay mounts and renders the projected
    // session-lost notice with no client write needed (#2625). Still clear the
    // per-client in-flight connect flags (not region-covered) so no competing
    // overlay lingers. Deliberately no disconnect-error signal — the session-lost
    // variant sources its message from the region, and a `failed` error would
    // otherwise drive the generic "Reconnect failed" variant.
    set((state) => ({
      terminalConnectDeadline: omitKey(state.terminalConnectDeadline, tabId),
      terminalWaitingForAgent: omitKey(state.terminalWaitingForAgent, tabId),
      terminalAutoRetryCount: omitKey(state.terminalAutoRetryCount, tabId),
      terminalAutoRetryNextAt: omitKey(state.terminalAutoRetryNextAt, tabId),
      terminalSpawnErrors: omitKey(state.terminalSpawnErrors, tabId),
    }));
    get().settleRestoreTab(tabId, "failed");
    const deadKey = monitorKeyForTab(collectLiveTabs(get()).find((t) => t.id === tabId));
    if (deadKey && currentMonitorsView().monitors[deadKey]) {
      get().disconnectMonitoring(deadKey);
    }
  },

  startFreshShellForTab: (tabId) => {
    // Arm the one-shot force-fresh flag first so the reconnect effect (re-run by
    // reconnectTerminal bumping the retry counter) reads it and skips the
    // re-attach branch, creating a brand-new session instead.
    set((state) => ({
      terminalForceFreshReconnect: { ...state.terminalForceFreshReconnect, [tabId]: true },
    }));
    get().reconnectTerminal(tabId);
  },
  setTerminalReattaching: (tabId, reattaching) =>
    set((state) => ({
      terminalReattaching: reattaching
        ? { ...state.terminalReattaching, [tabId]: true }
        : omitKey(state.terminalReattaching, tabId),
    })),
  dismissTerminalDisconnect: (tabId) =>
    set((state) => ({
      // The region keeps the terminal status / `exit` so the banner can detect the
      // dead session (`regionExited`, #2625); only flip the overlay off here by
      // entering view mode.
      terminalViewMode: { ...state.terminalViewMode, [tabId]: true },
    })),
  disconnectTerminal: (tabId) => {
    // Explicit user Disconnect: drop the live backend connection but
    // keep the tab open in a reconnectable state — distinct from closeTab, which
    // tears the tab down and loses its scrollback. Reuses the same intentional-
    // kill path the Open Connections panel uses: tag the kill so the terminal-
    // exit handler folds it as a user disconnect (view mode + Reconnect banner),
    // not an unexpected drop, then drop the session. A persistent daemon-backed
    // tab detaches (leaving the remote session running to re-attach on reconnect)
    // rather than killing it; every other type closes. No live session → no-op.
    const tab = collectLiveTabs(get()).find((t) => t.id === tabId);
    const sessionId = tab?.sessionId;
    if (!tab || !sessionId) return;
    get().markSessionKilled(sessionId);
    const drop = tab.persistentConnectionId
      ? apiDetachPersistentTab(sessionId, tabId)
      : apiCloseTerminal(sessionId, true);
    // A rejected close/detach leaves the session live, so clear the intentional-
    // kill marker (#4388): otherwise a later genuine drop would consume
    // it, be folded as a user kill, and silently skip auto-reconnect.
    void Promise.resolve(drop).catch((err: unknown) => {
      get().consumeSessionKilled(sessionId);
      frontendError(
        "terminal",
        `Failed to disconnect session ${sessionId} for tab ${tabId}: ${errorMessage(err)}`
      );
    });
  },
  reconnectTerminal: (tabId) =>
    set((state) => {
      // Backend-driven resilient reconnect (#2476 agent direct SSH): the
      // backend redrive is the sole reconnect authority for EVERY resilient tab
      // since #2205 PR-B — its park/retry loop legitimately outlasts the fixed
      // 90 s "connecting" deadline on a prolonged drop, and Terminal.tsx's
      // region-`reconnecting` branch waits for the backend outcome for direct SSH
      // just as it does for agent tabs. Arming a client wall-clock deadline here
      // would let it force-fail a tab the backend is still legitimately
      // recovering (agent AND direct SSH alike), so a resilient reconnect leaves
      // the deadline cleared — the backend give-up fold, not a client timer, is
      // what settles the tab (the give-up-aware wait in Terminal.tsx resolves
      // it). A non-resilient tab has no backend retry loop, so it keeps the
      // safety-net deadline (and a manual reconnect re-arms it via
      // `setTerminalConnecting(true)` on the client `createTerminal` path).
      const deferToBackendLoop = isResilientReconnectTabId(tabId);
      // The exited / exit-info / disconnect-error view-state now lives purely in
      // the region (#2625): a manual reconnect's `setTerminalConnecting(true)`
      // dispatches `session.connect` (region → connecting, clears `exit`); a
      // backend-driven reconnect keeps the region `reconnecting` — either way
      // `regionExited` goes false, so no client clear is needed here.
      return {
        terminalViewMode: omitKey(state.terminalViewMode, tabId),
        terminalReconnectStopped: omitKey(state.terminalReconnectStopped, tabId),
        terminalAgentDisconnected: omitKey(state.terminalAgentDisconnected, tabId),
        terminalAutoRetryCount: omitKey(state.terminalAutoRetryCount, tabId),
        terminalAutoRetryNextAt: omitKey(state.terminalAutoRetryNextAt, tabId),
        terminalWaitingForAgent: omitKey(state.terminalWaitingForAgent, tabId),
        terminalSpawnErrors: omitKey(state.terminalSpawnErrors, tabId),
        // The projected `connecting` status now drives the "Connecting…" overlay
        // (#2205 PR-B). A manual reconnect starts a fresh client connect whose
        // `setTerminalConnecting(true)` dispatches `session.connect` (region →
        // connecting); a backend-driven reconnect keeps the region `reconnecting`.
        // Fresh reconnect attempt: arm a new connecting deadline (any prior one
        // was cleared on disconnect) so the wall-clock timeout starts now —
        // except for a backend-driven agent reconnect, which owns its own timing.
        terminalConnectDeadline: deferToBackendLoop
          ? omitKey(state.terminalConnectDeadline, tabId)
          : {
              ...state.terminalConnectDeadline,
              [tabId]: {
                kind: "connecting" as const,
                at: clock.now() + connectTimeoutMs("connecting"),
              },
            },
        terminalRetryCounters: {
          ...state.terminalRetryCounters,
          [tabId]: (state.terminalRetryCounters[tabId] ?? 0) + 1,
        },
      };
    }),

  retryAutoReconnectNow: (tabId) => {
    if (currentSessionView()[tabId]?.status !== "reconnecting") return;
    mirrorSessionIntent("session.reconnectNow", tabId);
  },
  cancelAutoReconnect: (tabId, error) => {
    // The reconnect loop lives entirely in the region now (#2205 PR-B). No active
    // loop → nothing to cancel (avoid spuriously forcing the overlay).
    const session = currentSessionView()[tabId];
    if (session?.status !== "reconnecting") return;
    // A loop on the agent (#5396) stops by closing its session, whose exit
    // follows: keep that exit on the end strip, not view mode (#7622).
    if (session.agentReconnect) {
      set((state) => ({
        terminalReconnectStopped: { ...state.terminalReconnectStopped, [tabId]: true },
      }));
    }
    // The user stopped the loop: fold the region out of reconnecting
    // (`session.cancelReconnect` → disconnected, `endReason: user`) — the backend
    // is the sole reconnect authority.
    mirrorSessionIntent("session.cancelReconnect", tabId, error ?? undefined);
    // The `session.cancelReconnect` fold lands the region on `disconnected`
    // (`endReason: user`), which is enough for `regionExited` to mount the
    // standard disconnect overlay (Reconnect / View Scrollback) once the region
    // leaves reconnecting — no client exited write is needed (#2625).
    if (error) {
      // Stopped with a reason (attempts exhausted): show the "Reconnect failed"
      // overlay with that message. `setTerminalDisconnectWithError` folds
      // `session.connectFailed` → `failed` + `error` (the region carries both).
      get().setTerminalDisconnectWithError(tabId, error);
    }
  },
});

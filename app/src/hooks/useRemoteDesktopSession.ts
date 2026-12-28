import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "@/store/appStore";
import { activeTreeTabs } from "@/store/layoutSelectors";
import {
  remoteDesktopConnect,
  remoteDesktopCancelConnect,
  remoteDesktopDisconnect,
  remoteDesktopResize,
  remoteDesktopSendInput,
  remoteDesktopReleaseInput,
  remoteDesktopSendClipboard,
  remoteDesktopRemoteClipboardFiles,
  remoteDesktopBindClipboardFiles,
  remoteDesktopCertDecision,
  remoteDesktopPendingCertPrompt,
  remoteDesktopRequestFullFrame,
  remoteDesktopRetryReconnectNow,
} from "@/services/api";
import { remoteDesktopDispatcher } from "@/services/remoteDesktopDispatcher";
import type {
  GraphicalSessionState,
  RemoteDesktopStatePayload,
  MonitorRect,
  RemoteClipboardFile,
  RemoteDesktopInput,
  RemoteDesktopCertPromptPayload,
  ScaleMode,
} from "@/types/remoteDesktop";
import { effectiveScaleMode, isFixedResolution } from "@/types/remoteDesktop";
import {
  connectMonitorLayout,
  isMultiMonitor,
  monitorModeOf,
} from "@/components/RemoteDesktop/monitorLayout";
import {
  currentDevicePixelRatio,
  displayScalePercent,
} from "@/components/RemoteDesktop/canvasGeometry";
import { useMonitorLayoutRefresh } from "./useMonitorLayoutRefresh";
import { createOrderedSender, type OrderedSender } from "@/utils/orderedSender";
import { supersedesQueuedInput, type QueuedInput } from "./remoteDesktopInputQueue";
import { subscribeGuarded } from "./useTauriListener";
import { toast } from "@/components/ui";
import {
  RESIZE_REFUSED_FALLBACK,
  resizeRefusalReason,
  type ResizeRefusal,
} from "@/components/RemoteDesktop/resizeRefusal";
import { backendErrorMessage, isAuthFailure, parseBackendError } from "@/utils/backendErrorCode";
import {
  connectionErrorKindFromCode,
  type ConnectionErrorKind,
} from "@/utils/connectionErrorHints";
import { fireAndForget, frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { graphicalConnectionState } from "@/utils/connectionStateCopy";
import { clock } from "@/utils/clock";
import {
  discardGraphicalSecret,
  graphicalConnectFailed,
  graphicalConnectSucceeded,
} from "@/utils/graphicalSecretOnceConnected";

/** The outcome of a local → remote clipboard send (#6927). */
export type ClipboardSendOutcome = { sent: true } | { sent: false; reason: string };

/** Why a clipboard send did not happen, as shown to the user (#6927). */
export const CLIPBOARD_NOT_CONTROLLING = "This window does not control the session.";
export const CLIPBOARD_VIEW_ONLY = "The session is view-only.";
export const CLIPBOARD_NOT_CONNECTED = "The session is not connected.";

/** Everything a RemoteDesktopTab needs to drive one graphical session. */
export interface RemoteDesktopSession {
  /** The backend graphical session id, once connected. */
  sessionId: string | null;
  /** Current lifecycle state (drives overlays + the tab state-dot). */
  state: GraphicalSessionState;
  /** Auto-reconnect attempt number (for the reconnecting overlay). */
  reconnectAttempt: number;
  /**
   * Human-readable failure message, when the state carries one. While
   * reconnecting, why the previous attempt failed (#9388).
   */
  message: string | null;
  /**
   * Epoch ms of the auto-reconnect loop's next re-dial while it waits out its
   * backoff (#9388), else `null`: the reconnecting overlay counts down to it.
   */
  nextAttemptAt: number | null;
  /**
   * Typed category of the last connect failure (#5377): from the backend's
   * error code when the connect rejected, `auth` for an `authFailed` state,
   * else `other`. Drives the humanised heading, hint and credential re-entry.
   */
  errorKind: ConnectionErrorKind;
  /** The user aborted the connect or the auto-reconnect (#5377). */
  aborted: boolean;
  /** Latest remote → local clipboard text (for the shared panel). */
  remoteClipboard: string | null;
  /** Pending server-certificate trust prompt (#1767), or null when none. */
  certPrompt: RemoteDesktopCertPromptPayload | null;
  /** Answer the pending cert prompt: accept (once/remember) or reject. */
  respondCert: (accept: boolean, remember: boolean) => void;
  /** Whether the session is configured view-only (input suppressed). */
  viewOnly: boolean;
  /**
   * Configured scale mode (Fit / 1:1 / Match Window). Never "match" for a
   * fixed-resolution session — that falls back to "fit".
   */
  scaleMode: ScaleMode;
  /**
   * Whether the connection pins the remote to a fixed resolution or
   * to a multi-monitor layout (#3696): the canvas then only scales locally and
   * {@link resize} is a no-op.
   */
  fixedResolution: boolean;
  /**
   * The server refused to resize to follow the tab (#9768), with the reason in
   * plain language; `null` (or absent) while it follows. Cleared on a
   * reconnect, a new session, or a resize requested later that goes through.
   */
  resizeRefused?: ResizeRefusal | null;
  /** Whether the connection asks for more than one monitor (#3696). */
  multiMonitor: boolean;
  /**
   * Bumped whenever the session's monitor layout changed at runtime (#3696),
   * so the tab re-reads the monitors for its viewport selector.
   */
  monitorLayoutVersion: number;
  /** Send a protocol-agnostic input event (no-op while view-only/not-active). */
  sendInput: (event: RemoteDesktopInput) => void;
  /**
   * Release every key / mouse button held on the remote (#3402) — sent on
   * canvas / window focus loss. No-op while view-only or evicted (the backend
   * releases an evicted window's input itself on takeover).
   */
  releaseInput: () => void;
  /**
   * Request a new pixel resolution (Match Window / dynamic resize), with the
   * display scale in percent (#6928). No-op for a fixed-resolution session.
   */
  resize: (width: number, height: number, scalePercent?: number) => void;
  /**
   * Push local clipboard text to the remote. Resolves to the real outcome
   * (#6927): `sent` only once the backend confirmed it, else why not.
   */
  sendClipboard: (text: string) => Promise<ClipboardSendOutcome>;
  /**
   * List the files the remote copied to its clipboard, surfaced for a local
   * paste (#1804). Empty where the host has no delayed-render binding.
   */
  remoteClipboardFiles: () => Promise<RemoteClipboardFile[]>;
  /**
   * Bind the remote-copied clipboard files onto the host OS clipboard so they
   * can be pasted into any local app (#1804). Resolves to the number bound; the
   * bytes are fetched only on the real paste gesture.
   */
  bindClipboardFiles: () => Promise<number>;
  /** Manually reconnect after a failure or the auto-retry cap. */
  reconnect: () => void;
  /**
   * Abort the initial connect while it is still connecting (#4298): the backend
   * drops the half-open connection and the tab rests on the manual Reconnect
   * prompt. A no-op once the connect has finished.
   */
  cancelConnect: () => void;
  /**
   * Stop an in-progress backend auto-reconnect (#3364): tears the session down
   * and rests on the manual-reconnect prompt instead of dialling again.
   */
  cancelReconnect: () => void;
  /**
   * Skip the rest of the auto-reconnect loop's backoff and re-dial now
   * (#9388): the reconnecting overlay's Retry now.
   */
  retryReconnectNow: () => void;
  /**
   * End the session on the user's request (the toolbar's Disconnect, #5836):
   * tears the session down without dialling again, and the tab rests on the
   * "Disconnected" prompt with Reconnect and Close tab.
   */
  disconnect: () => void;
  /**
   * True while a session adopted from another window (a cross-window tab move,
   * #1904) is waiting for its first repaint. The tab shows the "Showing <host> in
   * this window…" wait over the still-blank destination canvas
   * until then, bounded by the first-frame timeout (#9289).
   */
  awaitingFirstFrame: boolean;
  /** Clear {@link awaitingFirstFrame} once the destination canvas paints a frame. */
  noteFirstFrame: () => void;
  /**
   * Why the full-frame request of an adopted session failed (#9289), or
   * `null` while it has not failed. The tab then rests on its "No picture in
   * this window" screen instead of waiting on.
   */
  fullFrameError: string | null;
  /**
   * How many times this adoption asked for a full frame again (#9289): each
   * new request restarts the tab's wait and its timeout.
   */
  fullFrameRequests: number;
  /**
   * Ask the adopted session for a full frame again (#9289) — the moved tab's
   * "Request the picture again", which keeps the session and only repaints.
   */
  requestFullFrameAgain: () => void;
  /**
   * Record that `sessionId` connected but sent no first frame in time (#8261),
   * or `null` once that no longer holds. While it holds the state reported to
   * the store (tab mark, status bar, tab list) is `connectFailed`, so they
   * agree with the tab's "No picture from the remote desktop" screen instead
   * of showing a live session.
   */
  noteFirstFrameTimedOut: (sessionId: string | null) => void;
}

/**
 * Whether another window of this app controls `sessionId` (#3388). Input,
 * resize and clipboard are then not sent — the backend drops them too — until
 * this window explicitly reclaims the session.
 */
function isWindowEvicted(sessionId: string): boolean {
  return useAppStore.getState().isSessionWindowEvicted(sessionId);
}

/**
 * The connect settings plus this display's scale (`desktopScalePercent`) when
 * the tab matches the remote to the window (#6928), so an RDP server starts
 * with its UI scaled for a HiDPI screen. Other sessions are left unchanged.
 */
function withDisplayScale(settings: Record<string, unknown>): Record<string, unknown> {
  const sizedByTab = !isFixedResolution(settings) && !isMultiMonitor(settings);
  const mode = effectiveScaleMode(
    (settings.scaleMode as ScaleMode | undefined) ?? "fit",
    !sizedByTab
  );
  if (mode !== "match") return settings;
  return { ...settings, desktopScalePercent: displayScalePercent(currentDevicePixelRatio()) };
}

/**
 * Owns the lifecycle of one graphical remote-desktop session for a tab (#1680).
 *
 * Protocol-blind: it drives the generic `remote_desktop_*` commands and reacts
 * to the generic `remote-desktop-state` / `-clipboard` events, so a VNC or RDP
 * session behaves identically. Frame and cursor painting live in
 * `RemoteDesktopCanvas`, keyed off the returned `sessionId`.
 *
 * The session-ownership lifecycle mirrors `FileBrowserTab`: the owned session is
 * disconnected on unmount, deferred to a microtask so React StrictMode's
 * mount→unmount→mount (whose remount re-runs the effect synchronously in the
 * same tick, cancelling the pending close) does not tear down a live session.
 */
export function useRemoteDesktopSession(tabId: string): RemoteDesktopSession {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [state, setState] = useState<GraphicalSessionState>("connecting");
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [nextAttemptAt, setNextAttemptAt] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<ConnectionErrorKind>("other");
  const [aborted, setAborted] = useState(false);
  const [remoteClipboard, setRemoteClipboard] = useState<string | null>(null);
  const [certPrompt, setCertPrompt] = useState<RemoteDesktopCertPromptPayload | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  // Set when this tab adopts a live session handed off from another window
  // (#1904); cleared when the destination canvas paints its first frame.
  const [awaitingFirstFrame, setAwaitingFirstFrame] = useState(false);
  // Why the adopted session's full-frame request failed (#9289), or null.
  const [fullFrameError, setFullFrameError] = useState<string | null>(null);
  // Each "Request the picture again" bumps this, restarting the tab's wait.
  const [fullFrameRequests, setFullFrameRequests] = useState(0);
  // The session that connected but sent no first frame in time (#8261).
  const [firstFrameTimedOutFor, setFirstFrameTimedOutFor] = useState<string | null>(null);
  // The monitor layout stamped into the last connect (#3696), or null.
  const [connectLayout, setConnectLayout] = useState<MonitorRect[] | null>(null);

  const sessionIdRef = useRef<string | null>(null);
  // Ask an adopted session for a full frame (#1904). A failure is no longer
  // only logged (#9289): it puts the moved tab on its resting screen, unless
  // the tab has since moved on to another session.
  const requestAdoptedFrame = useCallback((id: string) => {
    void remoteDesktopRequestFullFrame(id).catch((err) => {
      const why = errorMessage(err);
      frontendLog("remote_desktop", `request_full_frame failed: ${why}`);
      if (sessionIdRef.current === id) setFullFrameError(why);
    });
  }, []);
  // The last pixel size this tab asked the remote for (Match Window), recorded
  // even while another window controls the session so a Reclaim can re-assert
  // it (#3388). `null` until the canvas first requests a size.
  const desiredSizeRef = useRef<{
    width: number;
    height: number;
    scalePercent?: number;
  } | null>(null);
  // The session whose refused remote resize was already surfaced (#3463), so a
  // server that cannot resize (e.g. VNC without ExtendedDesktopSize) is
  // reported once, not on every debounced tab resize.
  const resizeNoticeSessionRef = useRef<string | null>(null);
  // The refused resize as session state (#9768): which session, why, and the
  // number of the request the server refused. A request resolving is only a
  // success when it was asked after the refusal: an older one still in flight
  // proves nothing, and a VNC server that prohibits resizing answers later
  // requests quietly without resizing.
  const [resizeRefusal, setResizeRefusal] = useState<{
    sessionId: string;
    reason: string;
    request: number;
  } | null>(null);
  const resizeRequestRef = useRef(0);
  // Cancellation token for the on-unmount disconnect, deferred to a microtask so
  // a same-tick effect re-run (React StrictMode's dev unmount→remount) can cancel
  // it before the live session is disconnected. The re-run's effect body flips
  // `cancelled` synchronously (below); the microtask drains only after that, so
  // the distinction between a StrictMode remount and a real unmount is a
  // deterministic ordering fact, not a wall-clock guess.
  const pendingCloseRef = useRef<{ cancelled: boolean } | null>(null);
  // Session id to adopt from a cross-window move, resolved once at first render
  // (#1904). A tab hydrated by `moveTabToWindow` carries `pendingScrollbackReplay`
  // + a live `sessionId`; the destination re-attaches to that session instead of
  // opening a fresh connection. `undefined` = not yet resolved; `null` = a
  // normal fresh connect. Held in a ref so it survives StrictMode re-mounts.
  const adoptSessionIdRef = useRef<string | null | undefined>(undefined);

  // Lifecycle events that arrived for sessions this tab did not know yet (#4017).
  // The backend emits `active` *before* `remote_desktop_connect` returns the id,
  // so the latest event per session is kept until the connect resolves.
  const earlyStatesRef = useRef(new Map<string, RemoteDesktopStatePayload>());
  // Whether a connect is in flight, i.e. whether unknown sessions' events are buffered.
  const connectPendingRef = useRef(false);
  // The in-flight connect attempt (#4298): its backend `connectId`, so Cancel or
  // closing the tab can abort it, and whether the user cancelled it, so its
  // rejection is not reported as a failure. `null` when no connect is pending.
  const connectAttemptRef = useRef<{ connectId: string; userCancelled: boolean } | null>(null);

  const setTabSessionId = useAppStore((s) => s.setTabSessionId);

  /** Apply one lifecycle event to this tab's state. */
  const applyState = useCallback(
    (payload: RemoteDesktopStatePayload) => {
      // Only a session that is in accepted the password (#5197, #6062): the RDP
      // helper still dials and signs in after the connect returned.
      if (payload.state === "active") graphicalConnectSucceeded(tabId);
      else if (payload.state === "authFailed" || payload.state === "connectFailed") {
        graphicalConnectFailed(tabId);
      }
      setState(payload.state);
      // A reconnect starts the remote afresh: it may follow the tab again.
      if (payload.state === "reconnecting" || payload.state === "connecting") {
        setResizeRefusal(null);
      }
      setReconnectAttempt(payload.reconnect_attempt);
      // When the waiting loop re-dials (#9388), on this computer's clock.
      setNextAttemptAt(
        payload.state === "reconnecting" && payload.next_attempt_in_ms !== undefined
          ? clock.now() + payload.next_attempt_in_ms
          : null
      );
      setMessage(payload.message ?? null);
      // A failure state carries the typed envelope code (#5380): a refused /
      // unreachable / unresolvable / timed-out host gets the terminal's heading
      // and hint, with `message` as the Details. An `authFailed` state is always
      // an auth failure, even from an older backend that sends no code.
      setErrorKind(
        payload.state === "authFailed" ? "auth" : connectionErrorKindFromCode(payload.code)
      );
      setAborted(false);
    },
    [tabId]
  );

  // Config is read once per (re)connect; it is stable for the tab's lifetime.
  const readTab = useCallback(
    () => activeTreeTabs(useAppStore.getState()).find((t) => t.id === tabId),
    [tabId]
  );

  const tabConfig = readTab()?.config;
  const settings = (tabConfig?.config ?? {}) as Record<string, unknown>;
  const viewOnly = settings.viewOnly === true;
  const multiMonitor = isMultiMonitor(settings);
  // A multi-monitor layout defines the remote size, never the tab (#3696).
  const fixedResolution = isFixedResolution(settings) || multiMonitor;
  const monitorLayoutVersion = useMonitorLayoutRefresh(
    sessionId,
    monitorModeOf(settings) === "all",
    connectLayout
  );
  const scaleMode = effectiveScaleMode(
    (settings.scaleMode as ScaleMode | undefined) ?? "fit",
    fixedResolution
  );

  // Resolve the adopt-on-move decision exactly once (#1904). A tab hydrated by
  // `moveTabToWindow` carries a live `sessionId` and the `pendingScrollbackReplay`
  // marker; a freshly-opened tab has neither and connects normally.
  if (adoptSessionIdRef.current === undefined) {
    const t = readTab();
    adoptSessionIdRef.current = t?.pendingScrollbackReplay && t?.sessionId ? t.sessionId : null;
  }

  // Connect (and reconnect on retryNonce bump).
  useEffect(() => {
    let canceled = false;

    if (pendingCloseRef.current !== null) {
      pendingCloseRef.current.cancelled = true;
      pendingCloseRef.current = null;
    }

    const connect = async () => {
      const tab = readTab();
      if (!tab) return;
      setState("connecting");
      setMessage(null);
      setErrorKind("other");
      setAborted(false);
      setReconnectAttempt(0);
      earlyStatesRef.current.clear();
      connectPendingRef.current = true;
      const attempt = { connectId: `${tabId}:rd:${crypto.randomUUID()}`, userCancelled: false };
      connectAttemptRef.current = attempt;
      const settle = () => {
        if (connectAttemptRef.current === attempt) connectAttemptRef.current = null;
      };
      try {
        // A multi-monitor connection carries the concrete layout of this
        // computer's displays (#3696); the backend normalizes it.
        const layout = await connectMonitorLayout(tab.config.config);
        setConnectLayout(layout);
        const connectSettings = withDisplayScale(
          layout ? { ...tab.config.config, monitorLayout: layout } : tab.config.config
        );
        // Name the saved connection (#4205) so a file transfer over this
        // session's side channel can resume after a restart.
        const id = await remoteDesktopConnect(
          tab.config.type,
          connectSettings,
          tab.connectionId,
          attempt.connectId
        );
        settle();
        connectPendingRef.current = false;
        if (canceled || attempt.userCancelled) {
          fireAndForget(
            remoteDesktopDisconnect(id),
            `disconnect orphaned remote-desktop session ${id}`
          );
          return;
        }
        sessionIdRef.current = id;
        setSessionId(id);
        setTabSessionId(tabId, id);
        // The events of this connect fired before the id was known (#4017). The
        // RDP helper may still dial or sign in (#6062): its state is the tab's
        // until it says active. A backend too old to send any is active.
        const early = earlyStatesRef.current.get(id);
        earlyStatesRef.current.clear();
        applyState(early ?? { session_id: id, state: "active", reconnect_attempt: 0 });
        frontendLog("remote_desktop", `session ${id} opened for tab ${tabId}`);
      } catch (err) {
        settle();
        connectPendingRef.current = false;
        earlyStatesRef.current.clear();
        // Unmounted, or cancelled by the user (who already sees "closed").
        if (canceled) return;
        // A failed, rejected or user-cancelled connect never saves the typed
        // password it was given (#5197); a stored one is left as it is.
        graphicalConnectFailed(tabId);
        if (attempt.userCancelled) return;
        // A rejected credential (typed `auth_failed`, #3390) keeps the
        // "Authentication failed" overlay instead of the generic connect error.
        const auth = isAuthFailure(err);
        setState(auth ? "authFailed" : "connectFailed");
        setErrorKind(auth ? "auth" : connectionErrorKindFromCode(parseBackendError(err).code));
        setMessage(backendErrorMessage(err));
      }
    };

    // Cross-window adoption (#1904): on the initial mount of a moved-in tab,
    // re-attach to the still-running session rather than opening a fresh one,
    // and ask the backend for a full frame so the blank destination canvas
    // repaints promptly. A later manual reconnect (retryNonce bump) connects
    // normally. The adopt is idempotent, so a StrictMode re-mount is harmless.
    const adoptId = retryNonce === 0 ? adoptSessionIdRef.current : null;
    if (adoptId) {
      sessionIdRef.current = adoptId;
      setSessionId(adoptId);
      setTabSessionId(tabId, adoptId);
      setState("active");
      setReconnectAttempt(0);
      setMessage(null);
      setAwaitingFirstFrame(true);
      setFullFrameError(null);
      frontendLog("remote_desktop", `adopting moved session ${adoptId} for tab ${tabId}`);
      requestAdoptedFrame(adoptId);
      // Consume the one-shot move marker so nothing else acts on it.
      useAppStore.getState().clearPendingScrollbackReplay(tabId);
    } else {
      void connect();
    }

    return () => {
      canceled = true;
      // A closed tab drops a typed password still waiting for its connect
      // (#5197). Deferred, like the disconnect below, so a StrictMode remount
      // (the tab still exists) keeps it for the remounted connect.
      queueMicrotask(() => {
        if (!readTab()) discardGraphicalSecret(tabId);
      });
      // Closing the tab while it is still connecting aborts the backend connect
      // (#4298) instead of letting it run on to its timeout. A StrictMode
      // remount starts a fresh attempt, so aborting this one is always safe.
      const attempt = connectAttemptRef.current;
      if (attempt) {
        connectAttemptRef.current = null;
        fireAndForget(
          remoteDesktopCancelConnect(attempt.connectId),
          `cancel connecting remote-desktop attempt ${attempt.connectId} on tab close`
        );
      }
      const id = sessionIdRef.current;
      if (id) {
        // Cross-window move (#1904): the destination window adopts this still-
        // running session, so the source must NOT disconnect the backend.
        // Consume the moving flag once and leave the session alive.
        if (useAppStore.getState().isSessionMoving(id)) {
          sessionIdRef.current = null;
          useAppStore.getState().clearMovingSession(id);
          return;
        }
        sessionIdRef.current = null;
        const token = { cancelled: false };
        pendingCloseRef.current = token;
        queueMicrotask(() => {
          // Cancelled by a remount's effect re-run — the session is still
          // mounted; leave it connected.
          if (token.cancelled) return;
          if (pendingCloseRef.current === token) pendingCloseRef.current = null;
          fireAndForget(
            remoteDesktopDisconnect(id),
            `disconnect remote-desktop session ${id} on tab close`
          );
          setTabSessionId(tabId, null);
        });
      }
    };
  }, [tabId, setTabSessionId, readTab, retryNonce, applyState, requestAdoptedFrame]);

  // Subscribe to lifecycle state for the tab's whole life, not per session
  // (#4017): a connect's own events fire before it returns the session id, so
  // events for a not-yet-known session are buffered while a connect is pending.
  // Routed through the window's one shared listener (#4378).
  useEffect(() => {
    let disposed = false;
    const dispose = subscribeGuarded(
      () =>
        remoteDesktopDispatcher.subscribeAllStates((payload) => {
          if (disposed) return;
          if (payload.session_id === sessionIdRef.current) {
            applyState(payload);
          } else if (connectPendingRef.current) {
            earlyStatesRef.current.set(payload.session_id, payload);
          }
        }),
      "remote_desktop",
      "remote desktop state events"
    );
    return () => {
      disposed = true;
      dispose();
    };
  }, [applyState]);

  // Subscribe to clipboard + cert-prompt events for this session, routed by
  // session id through the window's one shared listener per event type
  // (#4378) instead of a global listener per tab.
  useEffect(() => {
    if (!sessionId) return;
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    unlisteners.push(
      subscribeGuarded(
        () =>
          remoteDesktopDispatcher.subscribeClipboard(sessionId, (payload) => {
            if (disposed) return;
            setRemoteClipboard(payload.text);
          }),
        "remote_desktop",
        "remote desktop clipboard events"
      )
    );

    void remoteDesktopDispatcher
      .subscribeCertPrompt(sessionId, (payload) => {
        if (disposed) return;
        setCertPrompt(payload);
        frontendLog(
          "remote_desktop",
          `cert prompt for ${payload.host} (changed=${payload.changed})`
        );
      })
      .then((un) => {
        if (disposed) {
          un();
          return;
        }
        unlisteners.push(un);
        // The backend raises the prompt as soon as the connect returns — before
        // this listener existed — and then waits for a verdict: fetch a prompt
        // that is already pending so it is never missed (#4004).
        void remoteDesktopPendingCertPrompt(sessionId)
          .then((pending) => {
            if (disposed || pending === null || pending.session_id !== sessionId) return;
            setCertPrompt((current) => current ?? pending);
            frontendLog("remote_desktop", `pending cert prompt for ${pending.host} picked up`);
          })
          .catch((err) =>
            frontendLog("remote_desktop", `pending cert prompt fetch failed: ${errorMessage(err)}`)
          );
      })
      .catch((err: unknown) =>
        frontendLog("remote_desktop", `cert prompt subscribe failed: ${errorMessage(err)}`)
      );

    return () => {
      disposed = true;
      unlisteners.forEach((un) => un());
    };
  }, [sessionId]);

  // #3388: while another window controls this session (it shows "Taken over by
  // another window"), frames are emitted only to that window and this canvas
  // freezes on its last frame. When this window controls the session again —
  // the explicit Reclaim, or the other window closed and released it — re-send
  // this tab's size (the other window may have resized the remote) and ask for a
  // full frame so the stale canvas repaints. Never claims on its own.
  useEffect(() => {
    if (!sessionId) return;
    let wasEvicted = useAppStore.getState().isSessionWindowEvicted(sessionId);
    return useAppStore.subscribe((store) => {
      const nowEvicted = store.isSessionWindowEvicted(sessionId);
      const regained = wasEvicted && !nowEvicted;
      wasEvicted = nowEvicted;
      if (!regained || sessionIdRef.current !== sessionId) return;
      frontendLog("multi_window", `window regained graphical session ${sessionId}; repainting`);
      const size = desiredSizeRef.current;
      if (size) {
        void remoteDesktopResize(sessionId, size.width, size.height, size.scalePercent).catch(
          (err) =>
            frontendLog("remote_desktop", `resize after reclaim failed: ${errorMessage(err)}`)
        );
      }
      void remoteDesktopRequestFullFrame(sessionId).catch((err) =>
        frontendLog(
          "remote_desktop",
          `request_full_frame after reclaim failed: ${errorMessage(err)}`
        )
      );
    });
  }, [sessionId]);

  const respondCert = useCallback((accept: boolean, remember: boolean) => {
    const id = sessionIdRef.current;
    // Clear the dialog optimistically; the backend applies the verdict.
    setCertPrompt(null);
    if (!id) return;
    void remoteDesktopCertDecision(id, accept, remember).catch((err) =>
      frontendLog("remote_desktop", `cert_decision failed: ${errorMessage(err)}`)
    );
  }, []);

  // One ordered queue per hook for input and releases: separate async
  // invokes can overtake each other in the backend, and a key press must
  // never reach the remote before the Ctrl press that came first.
  const inputQueueRef = useRef<OrderedSender<QueuedInput> | null>(null);
  inputQueueRef.current ??= createOrderedSender<QueuedInput>({
    send: (item) =>
      item.event
        ? remoteDesktopSendInput(item.sessionId, item.event)
        : remoteDesktopReleaseInput(item.sessionId),
    onError: (err, item) =>
      frontendLog(
        "remote_desktop",
        `${item.event ? "send_input" : "release_input"} failed: ${errorMessage(err)}`
      ),
    merge: supersedesQueuedInput,
  });

  const sendInput = useCallback(
    (event: RemoteDesktopInput) => {
      const id = sessionIdRef.current;
      if (!id || viewOnly || isWindowEvicted(id)) return;
      inputQueueRef.current?.({ sessionId: id, event });
    },
    [viewOnly]
  );

  const releaseInput = useCallback(() => {
    const id = sessionIdRef.current;
    if (!id || viewOnly || isWindowEvicted(id)) return;
    inputQueueRef.current?.({ sessionId: id });
  }, [viewOnly]);

  const resize = useCallback(
    (width: number, height: number, scalePercent?: number) => {
      const id = sessionIdRef.current;
      // A fixed-resolution session never asks the remote to resize;
      // nothing is recorded either, so a Reclaim does not re-assert a size.
      if (!id || fixedResolution || width <= 0 || height <= 0) return;
      const size = { width: Math.round(width), height: Math.round(height), scalePercent };
      desiredSizeRef.current = size;
      // Another window sizes the remote while it controls the session (#3388);
      // the recorded size is re-asserted on Reclaim instead.
      if (isWindowEvicted(id)) return;
      const request = ++resizeRequestRef.current;
      void remoteDesktopResize(id, size.width, size.height, scalePercent).then(
        () => setResizeRefusal((r) => (r && r.sessionId === id && r.request < request ? null : r)),
        (err: unknown) => {
          const reason = backendErrorMessage(err);
          frontendLog("remote_desktop", `resize failed: ${reason}`);
          // The session keeps its size and the canvas scales locally; the
          // toolbar says so for as long as it lasts (#9768).
          const plain = resizeRefusalReason(reason);
          setResizeRefusal({ sessionId: id, reason: plain, request });
          // Tell the user why the remote did not follow the tab, once per session,
          // in the same plain words as the scaling menu; the backend's own
          // wording stays in the log above (#9889).
          if (resizeNoticeSessionRef.current === id) return;
          resizeNoticeSessionRef.current = id;
          // toast-policy: explains-outcome — the remote did not follow the tab size, and this says why
          toast.info("Remote desktop not resized", {
            id: `rd-resize-${id}`,
            description: `${plain} ${RESIZE_REFUSED_FALLBACK}`,
          });
        }
      );
    },
    [fixedResolution]
  );

  const sendClipboard = useCallback(
    async (text: string): Promise<ClipboardSendOutcome> => {
      const id = sessionIdRef.current;
      if (!id) return { sent: false, reason: CLIPBOARD_NOT_CONNECTED };
      if (viewOnly) return { sent: false, reason: CLIPBOARD_VIEW_ONLY };
      if (isWindowEvicted(id)) return { sent: false, reason: CLIPBOARD_NOT_CONTROLLING };
      try {
        const sent = await remoteDesktopSendClipboard(id, text);
        return sent ? { sent: true } : { sent: false, reason: CLIPBOARD_NOT_CONTROLLING };
      } catch (err) {
        frontendLog("remote_desktop", `send_clipboard failed: ${errorMessage(err)}`);
        return { sent: false, reason: errorMessage(err) };
      }
    },
    [viewOnly]
  );

  const remoteClipboardFiles = useCallback(async (): Promise<RemoteClipboardFile[]> => {
    const id = sessionIdRef.current;
    if (!id || isWindowEvicted(id)) return [];
    try {
      return await remoteDesktopRemoteClipboardFiles(id);
    } catch (err) {
      frontendLog("remote_desktop", `remote_clipboard_files failed: ${errorMessage(err)}`);
      return [];
    }
  }, []);

  const bindClipboardFiles = useCallback(async (): Promise<number> => {
    const id = sessionIdRef.current;
    if (!id || isWindowEvicted(id)) return 0;
    return await remoteDesktopBindClipboardFiles(id);
  }, []);

  const reconnect = useCallback(() => {
    // Tear down any existing session, then re-run the connect effect. A manual
    // reconnect always connects fresh, never re-adopts (#1904).
    const id = sessionIdRef.current;
    if (id) {
      sessionIdRef.current = null;
      fireAndForget(
        remoteDesktopDisconnect(id),
        `disconnect remote-desktop session ${id} before reconnect`
      );
    }
    setSessionId(null);
    setAwaitingFirstFrame(false);
    setFullFrameError(null);
    setRetryNonce((n) => n + 1);
  }, []);

  const cancelConnect = useCallback(() => {
    const attempt = connectAttemptRef.current;
    if (!attempt) {
      // The connect returned, but the helper still dials or signs in (#6062).
      const id = sessionIdRef.current;
      if (!id || (state !== "connecting" && state !== "authenticating")) return;
      graphicalConnectFailed(tabId);
      sessionIdRef.current = null;
      setState("closed");
      setAborted(true);
      setMessage(null);
      fireAndForget(remoteDesktopDisconnect(id), `abort remote-desktop session ${id}`);
      setTabSessionId(tabId, null);
      return;
    }
    attempt.userCancelled = true;
    connectAttemptRef.current = null;
    // A canceled connect never saves the typed password it was given (#5197).
    graphicalConnectFailed(tabId);
    setState("closed");
    setAborted(true);
    setReconnectAttempt(0);
    setMessage(null);
    fireAndForget(
      remoteDesktopCancelConnect(attempt.connectId),
      `cancel connecting remote-desktop attempt ${attempt.connectId}`
    );
  }, [tabId, state, setTabSessionId]);

  const cancelReconnect = useCallback(() => {
    // Disconnecting aborts the backend's reconnect loop (and any pending
    // attempt); the tab then shows the manual Reconnect prompt.
    const id = sessionIdRef.current;
    sessionIdRef.current = null;
    setState("closed");
    setAborted(true);
    setReconnectAttempt(0);
    setMessage(null);
    if (id) {
      fireAndForget(
        remoteDesktopDisconnect(id),
        `cancel reconnect of remote-desktop session ${id}`
      );
      setTabSessionId(tabId, null);
    }
  }, [tabId, setTabSessionId]);

  const retryReconnectNow = useCallback(() => {
    const id = sessionIdRef.current;
    if (!id) return;
    // The wait is over: the overlay stops counting down at once.
    setNextAttemptAt(null);
    fireAndForget(
      remoteDesktopRetryReconnectNow(id),
      `retry reconnect of remote-desktop session ${id} now`
    );
  }, []);

  const disconnect = useCallback(() => {
    const id = sessionIdRef.current;
    sessionIdRef.current = null;
    setState("closed");
    setAborted(false);
    setReconnectAttempt(0);
    setMessage(null);
    if (id) {
      fireAndForget(remoteDesktopDisconnect(id), `disconnect remote-desktop session ${id}`);
      setTabSessionId(tabId, null);
    }
  }, [tabId, setTabSessionId]);

  // Surface the session state to the store, keyed by tab (#7112), so the tab
  // strip and the status bar show a background session's state; removed when
  // the tab's pane unmounts.
  const setRemoteDesktopState = useAppStore((s) => s.setRemoteDesktopState);
  const clearRemoteDesktopState = useAppStore((s) => s.clearRemoteDesktopState);
  // A session that is up but never painted a frame failed to connect as far
  // as the user can tell (#8261): the tab shows "No picture from the remote
  // desktop", so the tab mark and status bar say "failed", not "connected".
  const reportedState: GraphicalSessionState =
    firstFrameTimedOutFor !== null &&
    firstFrameTimedOutFor === sessionId &&
    graphicalConnectionState(state) === "connected"
      ? "connectFailed"
      : state;
  useEffect(() => {
    setRemoteDesktopState(tabId, reportedState);
  }, [tabId, reportedState, setRemoteDesktopState]);
  useEffect(() => () => clearRemoteDesktopState(tabId), [tabId, clearRemoteDesktopState]);

  const noteFirstFrame = useCallback(() => {
    // The destination canvas painted a frame after a cross-window adoption
    // (#1904): drop the "Showing <host> in this window…" wait.
    setAwaitingFirstFrame(false);
    setFullFrameError(null);
  }, []);

  const requestFullFrameAgain = useCallback(() => {
    const id = sessionIdRef.current;
    if (!id) return;
    setFullFrameError(null);
    setAwaitingFirstFrame(true);
    setFullFrameRequests((n) => n + 1);
    requestAdoptedFrame(id);
  }, [requestAdoptedFrame]);

  const noteFirstFrameTimedOut = useCallback((id: string | null) => {
    setFirstFrameTimedOutFor(id);
  }, []);

  return {
    sessionId,
    state,
    reconnectAttempt,
    message,
    nextAttemptAt,
    errorKind,
    aborted,
    remoteClipboard,
    certPrompt,
    respondCert,
    viewOnly,
    scaleMode,
    fixedResolution,
    resizeRefused:
      resizeRefusal && resizeRefusal.sessionId === sessionId
        ? { reason: resizeRefusal.reason }
        : null,
    multiMonitor,
    monitorLayoutVersion,
    sendInput,
    releaseInput,
    resize,
    sendClipboard,
    remoteClipboardFiles,
    bindClipboardFiles,
    reconnect,
    cancelConnect,
    cancelReconnect,
    retryReconnectNow,
    disconnect,
    awaitingFirstFrame,
    noteFirstFrame,
    fullFrameError,
    fullFrameRequests,
    requestFullFrameAgain,
    noteFirstFrameTimedOut,
  };
}

/**
 * `useSessionAutoReconnect` — the terminal overlays' cut to the projected
 * session-lifecycle status (#2204 step 3, part of #2152 / #2139).
 *
 * The agentless auto-reconnect countdown overlay renders the loop's live detail
 * (phase, attempt, backoff countdown), sourced from the authoritative shared
 * `session-lifecycle` projection region. The backend drives the loop (#2205
 * PR-B); there is no local `appStore` record, mirror gate or fallback.
 *
 * The hook returns the {@link TerminalAutoReconnectState} the overlay renders:
 * the loop numbers from the region, plus the two per-client presentation values
 * the region does not carry — the wall-clock countdown anchor (fixed once per
 * backoff window) and the on-reconnect command from the tab's connection config
 * ({@link effectiveAutoReconnect}). Until the region has a record for the tab (or
 * when the transport cannot subscribe) the hook reports no active loop.
 */

import type { SessionEndCause } from "@/types/generated/SessionEndCause";
import { useEffect, useMemo, useRef, useState } from "react";

import { onReconnectCommandForTabId } from "@/store/appStore";
import {
  currentSessionView,
  effectiveAuthFailed,
  effectiveAutoReconnect,
  effectiveConnecting,
  effectiveConnectingMap,
  effectiveDisconnectError,
  effectiveDisconnectErrorMap,
  effectiveExited,
  effectiveEvicted,
  effectiveEvictedMap,
  effectiveExitedMap,
  effectiveExitInfo,
  effectiveFilesOnly,
  effectivePluginExit,
  effectiveReconnecting,
  effectiveReconnectingMap,
  effectiveWaitingForDeviceMap,
  effectiveReconnectTriggerError,
  ensureSessionSubscribed,
  logSessionBridgeFallback,
  onSessionView,
  type ProjectedSessionLifecycle,
  type SessionLifecycleView,
  type PluginSessionExit,
} from "@/store/sessionBridge";
import type { TerminalAutoReconnectState, TerminalExitInfo } from "@/types/terminal";
import { clock } from "@/utils/clock";

/**
 * The auto-reconnect display record for one tab, sourced from the authoritative
 * `session-lifecycle` region. `undefined` when no auto-reconnect loop is active
 * for the tab, before the region has a record for it, or when the transport
 * cannot subscribe.
 */
export function useSessionAutoReconnect(tabId: string): TerminalAutoReconnectState | undefined {
  const [projected, setProjected] = useState<ProjectedSessionLifecycle | undefined>(undefined);

  // Subscribe to the shared session-lifecycle region — the sole source of the
  // reconnect loop (#2205 PR-B). A transport that cannot subscribe (non-Tauri
  // without a socket) simply leaves the overlay with no active loop.
  useEffect(() => {
    let cancelled = false;
    const unsubscribe = onSessionView((next) => {
      if (!cancelled) setProjected(next[tabId]);
    });
    // `ensureSessionSubscribed` builds the transport eagerly, so a non-Tauri env
    // without a socket throws synchronously (not just a rejection) — guard both.
    try {
      ensureSessionSubscribed()
        .then((client) => {
          if (cancelled) return;
          const view = client.state.view as SessionLifecycleView | undefined;
          setProjected(view?.sessions?.[tabId]);
        })
        .catch((err) => logSessionBridgeFallback("subscribe", err));
    } catch (err) {
      logSessionBridgeFallback("subscribe", err);
    }
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [tabId]);

  // The wall-clock anchor for the countdown: `nextAttemptAt = now0 + delayMs`.
  // Fixed once per backoff window (keyed by attempt + delay) so the live
  // countdown keeps a stable deadline instead of re-anchoring on every render —
  // the per-client presentation the region does not carry. Re-anchors when the
  // loop advances to a new attempt; cleared when no `waiting` window is active.
  const anchorRef = useRef<{ key: string; now0: number } | null>(null);
  const onReconnectCommand = onReconnectCommandForTabId(tabId);

  if (projected?.reconnect.phase === "waiting") {
    const key = `${projected.reconnect.attempt}:${projected.reconnect.delayMs}`;
    if (anchorRef.current?.key !== key) {
      anchorRef.current = { key, now0: clock.now() };
    }
    return effectiveAutoReconnect(projected, anchorRef.current.now0, onReconnectCommand);
  }
  anchorRef.current = null;
  return effectiveAutoReconnect(projected, clock.now(), onReconnectCommand);
}

/**
 * The per-tab session-status slice the terminal overlays render: the connect /
 * reconnect flags, the disconnect error, the exit cause and the exited mount gate,
 * all sourced purely from the projected `session-lifecycle` region (#2625 — the
 * per-client `appStore` twins were deleted once the region became authoritative).
 */
export interface ProjectedSessionLifecycleSlice {
  /** True while an initial connect is in flight (region `status: connecting`). */
  connecting: boolean;
  /** True while the agent is actively reconnecting (region `status: reconnecting`). */
  reconnecting: boolean;
  /** The failed-(re)connect error, if any (region `status: failed` or the
   * terminal non-retryable `authFailed`, + `error`). */
  disconnectError: string | undefined;
  /** True when the projected status is the terminal, non-retryable `authFailed`
   * state: a genuine auth rejection. The overlay renders the same terminal
   * error treatment as a plain failure but with auth-specific wording; the user
   * must fix credentials and manually reconnect (the loop was never armed). */
  authFailed: boolean;
  /** The reconnect-trigger cause shown while reconnecting, if any (mirrors
   * `terminalReconnectTriggerErrors`, #2442). */
  reconnectTriggerError: string | undefined;
  /** True when the projected status is the terminal `sessionLost` state (#2512):
   * a resilient agent tab reconnected its transport but its live agent session
   * could not be recovered. Sourced directly from the region (no `appStore` twin —
   * the state is only ever emitted server-side by the backend redrive). */
  sessionLost: boolean;
  /** The backend-supplied "why the session could not be recovered" message shown
   * in the session-lost notice, if any (#2512). `undefined` unless `sessionLost`. */
  sessionLostError: string | undefined;
  /** True when another desktop/window took this session over
   * (single-attach): the overlay shows "Taken over" with a Reclaim action and
   * terminal input is dropped. Sourced from the region's sticky `evicted` state. */
  evicted: boolean;
  /** The backend-supplied "taken over by …" note, if any. `undefined` unless
   * `evicted`. */
  evictedMessage: string | undefined;
  /** How the session ended (#2615): the exit cause + code the disconnect overlay
   * derives its heading / subheading wording from. Sourced purely from the
   * projected region's `exit` metadata (#2625). `undefined` when no exit recorded. */
  exitInfo: TerminalExitInfo | undefined;
  /** True when the session has **exited** (#2621): the overlay/view-mode **mount**
   * gate, derived purely from the region's terminal statuses / `exit` metadata
   * ({@link effectiveExited}, #2625). */
  exited: boolean;
  /** True when the host refused the shell but SFTP works (#4078): the tab shows
   * the "no shell" info panel ({@link effectiveFilesOnly}). */
  filesOnly: boolean;
  /** Why the session's sandboxed plugin process failed, while it is ended
   * (#4188) — the plugin crash overlay's source ({@link effectivePluginExit}). */
  pluginExit: PluginSessionExit | undefined;
  /** How many attempts the backend reconnect loop made before it spent its
   * budget and gave up (#9544): the region rests `failed` with its loop in
   * `gaveup`. `undefined` when no loop gave up (a user's Stop rests
   * `disconnected`, so it never counts). */
  reconnectGaveUpAttempts?: number;
  /** Why the session's link last ended on its own (#5831): kept while the
   * reconnect loop runs and after it gives up, unlike {@link exitInfo}. */
  endCause: SessionEndCause | undefined;
}

/**
 * How many attempts the reconnect loop made before it gave up (#9544), or
 * `undefined` when it did not: the backend folds a spent budget to `failed`
 * with the loop in `gaveup`, keeping its attempt count.
 */
export function reconnectGaveUpAttempts(
  p: ProjectedSessionLifecycle | undefined
): number | undefined {
  if (p?.status !== "failed" || p.reconnect?.phase !== "gaveup") return undefined;
  return p.reconnect.attempt > 0 ? p.reconnect.attempt : undefined;
}

/**
 * `useProjectedSessionLifecycle` — the per-tab render cut for the terminal
 * lifecycle overlays (#2205 PR-A). Returns the connect / reconnect flags, the
 * disconnect error, the exit cause and the exited mount gate for one tab, sourced
 * purely from the shared `session-lifecycle` projection region (#2625 — the
 * per-client `appStore` twins were deleted). The direct analog of
 * {@link useSessionAutoReconnect} for the coarse status fields.
 */
export function useProjectedSessionLifecycle(tabId: string): ProjectedSessionLifecycleSlice {
  // The connect / reconnect / trigger status, the disconnect error, the exit cause
  // and the exited mount gate are all sourced purely from the region now the
  // per-client `terminalDisconnectErrors` / `terminalExitInfo` / `terminalExitedTabs`
  // slices are deleted (#2625).
  const [projected, setProjected] = useState<ProjectedSessionLifecycle | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = onSessionView((next) => {
      if (!cancelled) setProjected(next[tabId]);
    });
    // `ensureSessionSubscribed` builds the transport eagerly, so a non-Tauri env
    // without a socket throws synchronously (not just a rejection) — guard both.
    try {
      ensureSessionSubscribed()
        .then((client) => {
          if (cancelled) return;
          const view = client.state.view as SessionLifecycleView | undefined;
          setProjected(view?.sessions?.[tabId]);
        })
        .catch((err) => logSessionBridgeFallback("subscribe", err));
    } catch (err) {
      logSessionBridgeFallback("subscribe", err);
    }
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [tabId]);

  // Memoize the returned slice on the projected snapshot: every field derives
  // purely from `projected` (a stable `useState` reference that only changes when
  // the region emits a new snapshot), so keying on it keeps the returned object
  // referentially stable across unrelated re-renders — otherwise a fresh object
  // literal each render re-runs every consumer's effects / re-renders memoized
  // children even when nothing changed. Mirrors the sibling
  // `useProjectedSessionLifecycleMaps`, which already memoizes its map view.
  return useMemo(() => {
    const p = projected;
    const lost = p?.status === "sessionLost";
    return {
      connecting: effectiveConnecting(p),
      reconnecting: effectiveReconnecting(p),
      disconnectError: effectiveDisconnectError(p),
      authFailed: effectiveAuthFailed(p),
      reconnectTriggerError: effectiveReconnectTriggerError(p),
      sessionLost: lost,
      sessionLostError: lost ? p?.error : undefined,
      evicted: effectiveEvicted(p),
      evictedMessage: effectiveEvicted(p) ? p?.error : undefined,
      exitInfo: effectiveExitInfo(p),
      exited: effectiveExited(p),
      filesOnly: effectiveFilesOnly(p),
      pluginExit: effectivePluginExit(p),
      endCause: p?.endCause,
      reconnectGaveUpAttempts: reconnectGaveUpAttempts(p),
    };
  }, [projected]);
}

/**
 * The tab-id-keyed session-status maps the list consumers render: the tab-strip
 * status dot ({@link import("@/utils/tabStatus").deriveTabStatus}), Open
 * Connections' connecting filter and the split-panel overlay gates all read the
 * whole maps rather than a single tab. Same fields as
 * {@link useProjectedSessionLifecycle}, sourced purely from the region view (#2625).
 */
export interface ProjectedSessionLifecycleMaps {
  terminalConnecting: Record<string, boolean>;
  terminalReconnectingTabs: Record<string, boolean>;
  terminalDisconnectErrors: Record<string, string>;
  /**
   * Tabs whose live session is terminally lost (#2512). Region-only (no `appStore`
   * twin), so this is empty on the pre-cut path. It drives the tab-strip dot away
   * from a stale-green "connected" when the session could not be recovered (#2524).
   */
  terminalSessionLost: Record<string, boolean>;
  /** Tabs whose session another desktop/window took over. */
  terminalEvicted: Record<string, boolean>;
  /** Tabs whose session ended because its sandboxed plugin process failed
   * ({@link effectivePluginExit}, #8286), by how it failed: their mark is the
   * failed octagon, named by the crash strip's heading (#8288). */
  terminalPluginExits: Record<string, PluginSessionExit["kind"]>;
  /** Tabs whose session has **exited** (#2621): the overlay/view-mode mount gate,
   * derived purely from the region ({@link effectiveExitedMap}, #2625). Drives the
   * tab-strip status dot and the close-confirmation live count. */
  terminalExitedTabs: Record<string, boolean>;
  /**
   * The port of each tab whose reconnect loop waits for its unplugged serial
   * device (#7111, #9390): the strip says "Waiting for <device>", so the tab's
   * mark says it too rather than "Reconnecting".
   */
  terminalWaitingForDevice: Record<string, string>;
  /**
   * How each ended tab's session ended (#5955): its exit and its link's end
   * cause, for the tab strip to tell a process exit from a dropped link.
   */
  terminalEnds: Record<string, TerminalEnd>;
}

/** How one tab's session ended: its exit and its link's end cause (#5955). */
export interface TerminalEnd {
  exit: TerminalExitInfo | undefined;
  endCause: SessionEndCause | undefined;
}

/** Build the `tabId → end` map for every tab that has exited (#5955). */
function terminalEndsMap(
  view: Record<string, ProjectedSessionLifecycle>
): Record<string, TerminalEnd> {
  const map: Record<string, TerminalEnd> = {};
  for (const [tabId, life] of Object.entries(view)) {
    if (life.exit !== undefined || life.endCause !== undefined) {
      map[tabId] = { exit: effectiveExitInfo(life), endCause: life.endCause };
    }
  }
  return map;
}

/** Build the `tabId → kind` map of tabs whose plugin process failed (#8286). */
function pluginExitMap(
  view: Record<string, ProjectedSessionLifecycle>
): Record<string, PluginSessionExit["kind"]> {
  const map: Record<string, PluginSessionExit["kind"]> = {};
  for (const [tabId, life] of Object.entries(view)) {
    const exit = effectivePluginExit(life);
    if (exit) map[tabId] = exit.kind;
  }
  return map;
}

/** Build the `tabId → true` session-lost map from the projected region view. */
function sessionLostMap(view: Record<string, ProjectedSessionLifecycle>): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  for (const [tabId, life] of Object.entries(view)) {
    if (life.status === "sessionLost") map[tabId] = true;
  }
  return map;
}

/**
 * `useProjectedSessionLifecycleMaps` — the map-level render cut for the list
 * consumers (#2205 PR-A). Subscribes to the shared `session-lifecycle` region once
 * and returns the connect / reconnect / disconnect-error / exited maps sourced
 * purely from the region view (#2625); the analog of
 * {@link import("./useLayoutRenderTree").useLayoutRenderTree} for the lifecycle
 * status maps.
 */
export function useProjectedSessionLifecycleMaps(): ProjectedSessionLifecycleMaps {
  // Connect / reconnect / disconnect-error and the exited map are all sourced
  // purely from the region now the per-client `terminalDisconnectErrors` /
  // `terminalExitedTabs` slices are deleted (#2625).
  const [view, setView] = useState<Record<string, ProjectedSessionLifecycle>>(() =>
    currentSessionView()
  );

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = onSessionView((next) => {
      if (!cancelled) setView(next);
    });
    try {
      ensureSessionSubscribed()
        .then((client) => {
          if (cancelled) return;
          const clientView = client.state.view as SessionLifecycleView | undefined;
          setView(clientView?.sessions ?? {});
        })
        .catch((err) => logSessionBridgeFallback("subscribe", err));
    } catch (err) {
      logSessionBridgeFallback("subscribe", err);
    }
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  return useMemo(
    () => ({
      terminalConnecting: effectiveConnectingMap(view),
      terminalReconnectingTabs: effectiveReconnectingMap(view),
      terminalDisconnectErrors: effectiveDisconnectErrorMap(view),
      terminalSessionLost: sessionLostMap(view),
      terminalEvicted: effectiveEvictedMap(view),
      terminalPluginExits: pluginExitMap(view),
      terminalExitedTabs: effectiveExitedMap(view),
      terminalWaitingForDevice: effectiveWaitingForDeviceMap(view),
      terminalEnds: terminalEndsMap(view),
    }),
    [view]
  );
}

import type { GraphicalSessionState } from "@/types/remoteDesktop";
import type { FileBrowserTabState } from "@/types/terminal";
import { connectionStateWord, graphicalConnectionState } from "@/utils/connectionStateCopy";
import {
  graphicalEndCause,
  sessionEndKindOf,
  type SessionEndKind,
} from "@/components/Terminal/dropCopy";
import { pluginExitHeading, type PluginExitKind } from "@/components/Terminal/pluginExitCopy";
import { t, tf } from "@/i18n/catalog";
import { serialDeviceName } from "@/utils/serialDeviceName";

/**
 * Per-tab connection status derived from the real terminal-lifecycle maps.
 *
 * All of these maps are keyed by `tab.id`, so the derived status stays correct
 * for every tab — including background/inactive ones — without needing the tab
 * to be focused.
 */
export type TabStatus =
  | "connecting"
  /**
   * The session waits for something outside it before it goes on by itself
   * (#9390): its serial device to be plugged back in, or its agent to
   * connect. Nothing is being tried, so its mark is steady, not a spinner,
   * and it never reads "Reconnecting" or "Connecting".
   */
  | "waiting"
  | "starting"
  | "connected"
  /**
   * A service tab whose service runs but does not work (#8414): what it
   * reaches refuses, or its chained pair does not work on this computer.
   * Drawn with the warning mark, so it never reads as plain running.
   */
  | "degraded"
  | "failed"
  | "disconnected"
  | "exited"
  | "evicted"
  /**
   * An ended agent setup tab (#5980): its agent was installed (`finished`),
   * the user cancelled the setup (`cancelled`, #8282), the host is still being
   * checked, or the outcome is unknown (#5992). Not derived here: the tab
   * strip sets them from the setup's outcome; a failed setup is `failed`.
   */
  | "finished"
  | "cancelled"
  | "checking"
  | "unknown";

/**
 * A tab's status mark (#8279): its state and, once its session ended, how it
 * ended, which picks the ended mark's icon and tone.
 */
export interface TabMark {
  status: TabStatus;
  endKind?: SessionEndKind;
  /**
   * The mark's name when its status word would not say it (#8288): a tab
   * whose plugin crashed reads its crash strip's heading, not "Connection
   * failed". `undefined` keeps the status's own word.
   */
  label?: string;
}

/**
 * The subset of the app store's tab-lifecycle maps needed to derive a tab's
 * connection status. Each is a `Record<tabId, …>`; presence of a key is what
 * matters (error maps also carry a message, but the status only needs the key).
 */
export interface TabStatusMaps {
  /** True while a createTerminal call is in-flight. */
  terminalConnecting: Record<string, boolean>;
  /** True while the agent is actively trying to reconnect. */
  terminalReconnectingTabs: Record<string, boolean>;
  /** Spawn error message for a tab whose terminal failed to start. */
  terminalSpawnErrors: Record<string, string>;
  /** Error message from a failed reconnect (agent auto-reconnect exhausted). */
  terminalDisconnectErrors: Record<string, string>;
  /** True when a tab's terminal session has exited. */
  terminalExitedTabs: Record<string, boolean>;
  /**
   * True when a tab is in the terminal `sessionLost` state (#2512): the transport
   * came back but the live agent session could not be recovered. Sourced from the
   * projected `session-lifecycle` region (it has no `appStore` twin), so it is
   * optional — absent on the pre-cut path and for consumers that do not read the
   * region. Without it a lost session falls through to `connected` and shows a
   * stale-green dot (#2524).
   */
  terminalSessionLost?: Record<string, boolean>;
  /**
   * True when another desktop/window took the tab's session over
   * (single-attach). Region-only, so optional like `terminalSessionLost`.
   */
  terminalEvicted?: Record<string, boolean>;
  /**
   * True when a tab's session ended because its sandboxed plugin process
   * failed (#8286), by how it failed: it crashed, stopped responding, used
   * too much memory or sent invalid data. The tab shows the failed mark, the
   * failure octagon its crash strip draws, not an ended session's mark, named
   * by the strip's heading (#8288). Region-only, so optional.
   */
  terminalPluginExits?: Record<string, PluginExitKind>;
  /**
   * True while a tab with shell integration on has not yet received its
   * shell's first OSC 133 command mark (#5891): the shell is still starting or
   * waits for input (a startup question) before its first prompt. Optional:
   * consumers that only ask "is this session live?" (broadcast, macros) omit it,
   * so a starting shell still receives input.
   */
  terminalAwaitingFirstPrompt?: Record<string, boolean>;
  /**
   * True when a tab's session ended because its process exited (#5955), not
   * because a link dropped or the user disconnected it: the tab shows a neutral
   * "exited" marker instead of a dropped link's mark. Optional: only the tab
   * strip tells the two apart.
   */
  terminalProcessExited?: Record<string, boolean>;
  /**
   * The kind of end of each ended tab (#8279), the one the session-end notice
   * names, so the tab's mark draws the notice's icon for the same cause.
   * Optional: consumers that only ask "is this session live?" omit it.
   */
  terminalEndKinds?: Record<string, SessionEndKind>;
  /**
   * The name of the window that took a tab's session over (#3368, #8641),
   * when that is another window of this app: the pane shows "Taken over by
   * another window" and pauses input, so the mark must not read Connected.
   * Window-local (the region is per desktop), so optional.
   */
  terminalWindowEvicted?: Record<string, string>;
  /**
   * The attempt number while an agent session's first connect is retried
   * (#5397, #8641): the pane shows "Reconnecting · Attempt n of N" even
   * during the backoff, while the last attempt's spawn error is set. Optional:
   * client-side, consumers that only ask "is this session live?" omit it.
   */
  terminalAutoRetryCount?: Record<string, number>;
  /**
   * The agent a tab waits for before its session starts (#8641): the pane
   * shows "Waiting for the agent to connect". Client-side, so optional.
   */
  terminalWaitingForAgent?: Record<string, string>;
  /**
   * The port of each tab whose reconnect loop waits for its unplugged serial
   * device (#7111, #9390): the strip shows "Waiting for <device>". Sourced
   * from the region, so optional like `terminalSessionLost`.
   */
  terminalWaitingForDevice?: Record<string, string>;
  /**
   * True while a tab reattaches to its background session (#8641): the pane
   * shows "Restoring session…". Client-side, so optional.
   */
  terminalReattaching?: Record<string, boolean>;
}

/**
 * The phase of a terminal tab's connect pane (#8641): what
 * `TerminalConnectionOverlay` shows, in its order (restoring first, then
 * waiting for the agent, then an agent-spawn retry, then a connect in flight,
 * then the resting failure). `null` when the tab shows no connect pane. The
 * split view picks the pane with it, the overlay picks its card with it and
 * the tab mark derives from it, so the three never disagree.
 */
export type TerminalConnectPhase =
  | "restoring"
  | "waitingForAgent"
  | "retrying"
  | "connecting"
  | "failed";

/** The maps {@link terminalConnectPhase} reads. */
export type TerminalConnectPhaseMaps = Pick<
  TabStatusMaps,
  | "terminalConnecting"
  | "terminalSpawnErrors"
  | "terminalAutoRetryCount"
  | "terminalWaitingForAgent"
  | "terminalReattaching"
>;

/** The connect pane a terminal tab shows, if any (#8641). */
export function terminalConnectPhase(
  maps: TerminalConnectPhaseMaps,
  tabId: string
): TerminalConnectPhase | null {
  if (maps.terminalReattaching?.[tabId]) return "restoring";
  if (maps.terminalWaitingForAgent?.[tabId]) return "waitingForAgent";
  if ((maps.terminalAutoRetryCount?.[tabId] ?? 0) > 0) return "retrying";
  if (maps.terminalConnecting[tabId]) return "connecting";
  if (maps.terminalSpawnErrors[tabId]) return "failed";
  return null;
}

/**
 * Derive the connection-status dot for a single tab from the tab-id-keyed
 * lifecycle maps.
 *
 * Priority order (most severe / most terminal first):
 *  0. `evicted`      — another desktop or another window of this app (#3368)
 *     controls the session; it is alive but not ours, so it must never read
 *     as `connected` (and input, e.g. broadcast, must skip it).
 *  1. `disconnected` (session lost) — the live session is unrecoverable (#2512);
 *     this is terminal, so it wins over a lingering in-flight connect flag.
 *  2. `waiting`      — the pane says "Waiting for …" (#9390): its agent to
 *     connect, or its unplugged serial device during a reconnect.
 *     `connecting`   — the connect pane shows a phase in progress
 *     ({@link terminalConnectPhase}: restoring, an agent-spawn retry even
 *     during its backoff, a connect), or a reconnect is in flight (#8641).
 *  3. `failed`       — a spawn or reconnect attempt errored out, or the
 *     session's sandboxed plugin process failed (#8286).
 *  4. `exited`       — the session's process exited on its own (#5955).
 *     `disconnected` — the session ended otherwise, without a recorded error.
 *  5. `starting`     — live, but shell integration is on and the shell has not
 *     reached its first prompt yet (#5891); a neutral dot, not green.
 *  6. `connected`    — no lifecycle flags set (the live, healthy state).
 *
 * @param maps  The tab-lifecycle maps (typically a slice of the app store).
 * @param tabId The tab whose status to derive.
 */
export function deriveTabStatus(maps: TabStatusMaps, tabId: string): TabStatus {
  if (maps.terminalEvicted?.[tabId] || maps.terminalWindowEvicted?.[tabId]) {
    return "evicted";
  }
  // Session-lost is a terminal outcome: the transport recovered but the live
  // session is gone (#2512). It takes precedence over the in-flight/error flags
  // so the dot never lingers green (or pulses "connecting") after the loss (#2524).
  if (maps.terminalSessionLost?.[tabId]) {
    return "disconnected";
  }
  // The connect pane's phase, in its own order (#8641): a retry's backoff keeps
  // the last attempt's spawn error set, but the pane says "Reconnecting".
  const phase = terminalConnectPhase(maps, tabId);
  if (tabWaitingLabel(maps, tabId) !== undefined) return "waiting";
  if ((phase !== null && phase !== "failed") || maps.terminalReconnectingTabs[tabId]) {
    return "connecting";
  }
  if (
    maps.terminalSpawnErrors[tabId] ||
    maps.terminalDisconnectErrors[tabId] ||
    maps.terminalPluginExits?.[tabId]
  ) {
    return "failed";
  }
  if (maps.terminalExitedTabs[tabId]) {
    return maps.terminalProcessExited?.[tabId] ? "exited" : "disconnected";
  }
  if (maps.terminalAwaitingFirstPrompt?.[tabId]) {
    return "starting";
  }
  return "connected";
}

/**
 * What a terminal tab waits for, in its pane's words (#9390), or `undefined`
 * when it waits for nothing: "Waiting for agent" while its session waits for
 * its agent to connect, and "Waiting for <device>" (the reconnect strip's
 * heading) while its reconnect waits for its unplugged serial device. The
 * tab's `waiting` mark is named by it, and so is every place that says the
 * tab's state (the tab list, the palette, the agent's session rows).
 */
export function tabWaitingLabel(
  maps: Pick<
    TabStatusMaps,
    | "terminalConnecting"
    | "terminalSpawnErrors"
    | "terminalAutoRetryCount"
    | "terminalWaitingForAgent"
    | "terminalReattaching"
    | "terminalReconnectingTabs"
    | "terminalWaitingForDevice"
  >,
  tabId: string
): string | undefined {
  const phase = terminalConnectPhase(maps, tabId);
  if (phase === "waitingForAgent") return t("terminal.waitingForAgent.status");
  const port = maps.terminalWaitingForDevice?.[tabId];
  // The device wait is a reconnect: a connect pane phase in progress wins,
  // as it wins over the reconnect's "Reconnecting".
  if (port && maps.terminalReconnectingTabs[tabId] && (phase === null || phase === "failed")) {
    return tf("drop.deviceWait.heading", { device: serialDeviceName(port) });
  }
  return undefined;
}

/**
 * The name of a terminal tab's mark when its status word would not say it
 * (#8288), in its pane's words (#8641): a reconnecting or retrying tab reads
 * "Reconnecting" (#8496); a waiting tab what it waits for
 * ({@link tabWaitingLabel}, #9390); a reattaching tab "Restoring session"; a tab another
 * window took over names that window; a lost session reads "Session lost",
 * not "Session ended"; a tab whose plugin process failed reads its crash
 * strip's heading ("The plugin stopped unexpectedly"), not "Connection
 * failed", whenever its pane shows that strip. A restart that failed to start
 * is a failed connection again, so it keeps the status's word. `undefined`
 * keeps the status's own word.
 */
export function deriveTabStatusLabel(maps: TabStatusMaps, tabId: string): string | undefined {
  const status = deriveTabStatus(maps, tabId);
  if (status === "evicted") {
    // A desktop take-over keeps the status word; a window take-over names it.
    const windowName = maps.terminalEvicted?.[tabId]
      ? undefined
      : maps.terminalWindowEvicted?.[tabId];
    return windowName ? tf("terminal.evicted.windowStatus", { window: windowName }) : undefined;
  }
  if (status === "waiting") return tabWaitingLabel(maps, tabId);
  if (status === "disconnected" && maps.terminalSessionLost?.[tabId]) {
    return t("terminal.sessionLost.status");
  }
  if (status === "connecting") {
    const phase = terminalConnectPhase(maps, tabId);
    if (phase === "restoring") return t("terminal.restoring.status");
    // An agent-spawn retry says "Reconnecting", as its pane does (#8641).
    if (phase === "retrying") return connectionStateWord("reconnecting");
    // A reconnecting tab says "Reconnecting", as its strip does (#8496) and as
    // a reconnecting remote desktop's tab does; a connect stays "Connecting".
    if (phase === null && maps.terminalReconnectingTabs[tabId]) {
      return connectionStateWord("reconnecting");
    }
    return undefined;
  }
  const kind = maps.terminalPluginExits?.[tabId];
  if (!kind || status !== "failed") return undefined;
  if (maps.terminalSpawnErrors[tabId]) return undefined;
  return pluginExitHeading(kind);
}

/**
 * A terminal tab's status mark (#8279): its status, how its session ended,
 * and its name when the status word would not say it (#8288), as the command
 * palette's open tabs draw it; the tab strip and its tab list name it with
 * {@link deriveTabStatusLabel} too.
 */
export function deriveTabMark(maps: TabStatusMaps, tabId: string): TabMark {
  return {
    status: deriveTabStatus(maps, tabId),
    endKind: deriveTabEndKind(maps, tabId),
    label: deriveTabStatusLabel(maps, tabId),
  };
}

/**
 * How an ended terminal tab ended (#8279), for its mark's icon and tone: the
 * kind its session-end notice names. A lost session is a dropped link, as its
 * notice draws; an end with no recorded cause is too, as the notice reads it.
 * `undefined` while the session has not ended.
 */
export function deriveTabEndKind(maps: TabStatusMaps, tabId: string): SessionEndKind | undefined {
  const status = deriveTabStatus(maps, tabId);
  if (status !== "disconnected" && status !== "exited") return undefined;
  if (maps.terminalSessionLost?.[tabId]) return "link";
  return maps.terminalEndKinds?.[tabId] ?? (status === "exited" ? "exited" : "link");
}

/**
 * How an ended remote-desktop tab ended (#8279): the kind a terminal draws
 * for the same cause, which the desktop's "Session ended" draws too.
 * `undefined` while the session has not ended.
 */
export function remoteDesktopTabEndKind(
  state: GraphicalSessionState | undefined
): SessionEndKind | undefined {
  const cause = state ? graphicalEndCause(state) : undefined;
  return cause ? sessionEndKindOf(cause) : undefined;
}

/**
 * The tab mark of a remote-desktop (RDP / VNC) tab (#7112), with the marks a
 * terminal tab uses: a reconnecting desktop spins like a reconnecting
 * terminal, and an ended session shows the ended mark, whose icon follows its
 * cause ({@link remoteDesktopTabEndKind}). `undefined` (the tab's pane has not
 * reported a state yet) draws none.
 */
export function remoteDesktopTabStatus(
  state: GraphicalSessionState | undefined
): TabStatus | undefined {
  if (!state) return undefined;
  const shared = graphicalConnectionState(state);
  switch (shared) {
    case "connecting":
    case "reconnecting":
      return "connecting";
    case "connected":
      return "connected";
    case "failed":
      return "failed";
    case "ended":
      return "disconnected";
  }
}

/**
 * A remote-desktop tab's full mark (#9387): its status, how its session
 * ended, and its name in the shared words, as its tab names it, so a
 * reconnecting desktop reads "Reconnecting", not "Connecting". `undefined`
 * until its pane reported a state.
 */
export function remoteDesktopTabMark(
  state: GraphicalSessionState | undefined
): TabMark | undefined {
  const status = remoteDesktopTabStatus(state);
  if (!state || !status) return undefined;
  return {
    status,
    endKind: remoteDesktopTabEndKind(state),
    label: connectionStateWord(graphicalConnectionState(state)),
  };
}

/**
 * The tab mark of a terminal-less file-browser tab (#9550), with the marks a
 * terminal tab uses: connecting spins, a failed connect shows the failed
 * mark, and a session its Disconnect ended shows the ended mark. `undefined`
 * (the tab's pane has not reported a state yet) draws none.
 */
export function fileBrowserTabStatus(
  state: FileBrowserTabState | undefined
): TabStatus | undefined {
  switch (state) {
    case "connecting":
      return "connecting";
    case "connected":
      return "connected";
    case "failed":
      return "failed";
    case "ended":
      return "disconnected";
    case undefined:
      return undefined;
  }
}

/**
 * How an ended file-browser tab ended (#9550): only its Disconnect ends it,
 * so the user's own end. `undefined` while the session has not ended.
 */
export function fileBrowserTabEndKind(
  state: FileBrowserTabState | undefined
): SessionEndKind | undefined {
  return state === "ended" ? "user" : undefined;
}

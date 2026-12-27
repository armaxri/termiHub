import { TerminalTab } from "@/types/terminal";
import { getCommandMarkTracker, type CommandActivity } from "@/services/commandMarks";
import { regionExited, type ProjectedSessionLifecycle } from "@/store/sessionBridge";
import { connectOverlayIdentity } from "@/utils/connectStages";

/**
 * The subset of the app store's tab-lifecycle maps needed to decide whether a
 * tab still holds a backend session. Each is a `Record<tabId, …>`; presence of
 * the key is what matters.
 */
export interface LiveSessionMaps {
  /** True when a tab's terminal session has exited. */
  terminalExitedTabs: Record<string, boolean>;
  /** Spawn error message for a tab whose terminal failed to start. */
  terminalSpawnErrors: Record<string, string>;
}

/**
 * The maps the close rule ({@link tabSessionLiveness}) reads: the exit and
 * spawn-error maps, plus each tab's projected `session-lifecycle` record
 * (`currentSessionView()`), which says whether the link is up, still
 * connecting or reconnecting (#8643).
 */
export interface CloseSessionMaps extends LiveSessionMaps {
  sessions: Readonly<Record<string, ProjectedSessionLifecycle | undefined>>;
  /**
   * Whether another window of this app controls the session (#3368), the
   * store's `isSessionWindowEvicted`. Such a tab is `takenOver` (#9027).
   * Absent: no window take-over is known.
   */
  isSessionWindowEvicted?: (sessionId: string | null | undefined) => boolean;
  /**
   * The tabs whose `create_connection` is still in flight here (#5112), the
   * store's `startingConnects`; presence of the key is what matters. A
   * `connecting` tab that has a `sessionId` and is not in it is `created`
   * (#9640).
   */
  startingConnects: Readonly<Record<string, unknown>>;
}

/** The tab fields the session rules read. */
export type SessionTab = Pick<TerminalTab, "id" | "contentType" | "persistentConnectionId"> &
  Partial<Pick<TerminalTab, "config" | "sessionId">>;

/**
 * What closing a tab would end (#8643), the one rule every close confirm reads:
 * the single-tab close, the bulk closes and the window close.
 *
 * - `none`: nothing. Not a terminal, a background session that only detaches,
 *   or a session that exited or failed to start.
 * - `connecting`: the first connect is still running. No session exists yet;
 *   closing cancels the connect.
 * - `created`: the projected lifecycle still reads `connecting`, but the tab
 *   already has its `sessionId` and is no longer in `startingConnects`:
 *   `create_connection` returned and the `session.connected` fold is still on
 *   its way (#9636, #9640). The session runs and closing ends it; its command
 *   marks are not settled yet, so its activity is unknown.
 * - `reconnecting`: a direct link (SSH, Telnet, serial, local) dropped and the
 *   reconnect runs. The far side's shell and its programs went with the link
 *   (the strip says "Running programs are lost"); closing cancels the loop.
 * - `agentReconnecting`: a session on a termiHub remote agent is reconnecting.
 *   The agent reattaches it if it still runs, so the shell may still be alive
 *   there, and closing ends it.
 * - `takenOver`: another termiHub (`evicted`) or another window of this app
 *   controls the session (#9027). Closing the tab only drops this window's
 *   view; the session keeps running there (`close_terminal`, #3401).
 * - `live`: the session is up.
 */
export type TabSessionLiveness =
  | "none"
  | "connecting"
  | "created"
  | "reconnecting"
  | "agentReconnecting"
  | "takenOver"
  | "live";

/** Who controls a `takenOver` tab's session (#9027): another termiHub or another window. */
export type TakenOverBy = "desktop" | "window";

/**
 * The close rule (#8643, see {@link TabSessionLiveness}). Only `live`,
 * `created` and `agentReconnecting` hold a session a close would end
 * ({@link livenessEndsSession}). Every close path (single tab, panel, tab
 * group, bulk, layout replace and window close) reads it, so a tab with a
 * `sessionId` whose connect finished is asked about whatever its projected
 * lifecycle says (#9640).
 *
 * @param tab  The tab to test.
 * @param maps The lifecycle maps (a slice of the app store plus the projected
 *             session view).
 */
export function tabSessionLiveness(tab: SessionTab, maps: CloseSessionMaps): TabSessionLiveness {
  if (!tabHoldsSession(tab, maps)) return "none";
  const life = maps.sessions[tab.id];
  if (regionExited(life)) return "none";
  if (takenOverBy(tab, maps)) return "takenOver";
  if (life && linkReconnecting(life)) {
    return tab.config && connectOverlayIdentity(tab.config).viaAgent
      ? "agentReconnecting"
      : "reconnecting";
  }
  if (life?.status === "connecting") {
    // The created session whose `connected` fold is still on its way (#9640).
    // A tab still starting here keeps `connecting`, even when it carries the
    // id of an earlier session (#5112).
    return tab.sessionId && !(tab.id in maps.startingConnects) ? "created" : "connecting";
  }
  return "live";
}

/**
 * Who controls the tab's session when this window does not (#9027): `desktop`
 * for another termiHub (the projected sticky `evicted` state), `window` for
 * another window of this app. `null` when this window controls it.
 */
export function takenOverBy(tab: SessionTab, maps: CloseSessionMaps): TakenOverBy | null {
  if (maps.sessions[tab.id]?.status === "evicted") return "desktop";
  if (tab.sessionId && maps.isSessionWindowEvicted?.(tab.sessionId)) return "window";
  return null;
}

/** The link is down and a reconnect runs (status or the backoff loop). */
function linkReconnecting(life: ProjectedSessionLifecycle): boolean {
  return (
    life.status === "reconnecting" ||
    life.reconnect.phase === "waiting" ||
    life.reconnect.phase === "connecting"
  );
}

/** Whether a tab in this state holds a session that closing would end. */
export function livenessEndsSession(liveness: TabSessionLiveness): boolean {
  return liveness === "live" || liveness === "created" || liveness === "agentReconnecting";
}

/**
 * Whether closing this tab would end a session (#8643): the destructive case
 * that warrants a close confirmation. See {@link tabSessionLiveness}.
 */
export function tabHasLiveSession(tab: SessionTab, maps: CloseSessionMaps): boolean {
  return livenessEndsSession(tabSessionLiveness(tab, maps));
}

/**
 * Count how many tabs in a list hold a session a close would end, for the
 * count-aware panel and tab-group close confirmations.
 */
export function countLiveSessions(tabs: ReadonlyArray<SessionTab>, maps: CloseSessionMaps): number {
  return tabs.reduce((n, tab) => (tabHasLiveSession(tab, maps) ? n + 1 : n), 0);
}

/**
 * Whether a terminal tab still holds a backend session at all, whatever its
 * link is doing: a terminal tab that has not exited, did not fail to spawn and
 * is not a background session. The tab menus offer Disconnect / End session
 * by it, since that also cancels a connect or a reconnect. Close confirms use
 * {@link tabSessionLiveness} instead.
 */
export function tabHoldsSession(
  tab: Pick<TerminalTab, "id" | "contentType" | "persistentConnectionId">,
  maps: LiveSessionMaps
): boolean {
  if (tab.contentType !== "terminal") return false;
  if (tab.persistentConnectionId) return false;
  if (maps.terminalExitedTabs[tab.id]) return false;
  if (maps.terminalSpawnErrors[tab.id]) return false;
  return true;
}

/**
 * What runs in a tab's session (#6751), from its shell's OSC 133 command marks,
 * else from the local foreground-process probe's answer in `probed` (#6804, see
 * `withProbedActivity` in `@/utils/foregroundProbe`). `unknown` when neither
 * tells: no mounted terminal, a shell that does not report running commands
 * and no probe answer. Callers treat that like `running` (the safe default).
 *
 * This reads the marks whatever the link does; a close confirm reads
 * {@link tabSessionActivity}, which ignores marks recorded before a drop.
 */
export function tabCommandActivity(
  tabId: string,
  probed?: ReadonlyMap<string, CommandActivity>
): CommandActivity {
  const marks = getCommandMarkTracker(tabId)?.commandActivity() ?? { state: "unknown" };
  if (marks.state !== "unknown") return marks;
  return probed?.get(tabId) ?? marks;
}

const UNKNOWN_ACTIVITY: CommandActivity = { state: "unknown" };

/**
 * What runs in a tab's session for a close confirm (#8643): the command marks
 * and probe answer ({@link tabCommandActivity}) while the session is `live`.
 * While an agent session reconnects, the marks date from before the drop and
 * the probe cannot see the agent, so the answer is `unknown` (a close asks).
 * So is a `created` session's (#9640): its marks are not settled yet.
 * A tab with no session to end runs nothing: `idle`.
 */
export function tabSessionActivity(
  tabId: string,
  liveness: TabSessionLiveness,
  probed?: ReadonlyMap<string, CommandActivity>
): CommandActivity {
  if (liveness === "live") return tabCommandActivity(tabId, probed);
  if (liveness === "agentReconnecting" || liveness === "created") return UNKNOWN_ACTIVITY;
  return { state: "idle" };
}

/**
 * The tabs whose editor holds unsaved changes (`editorDirtyTabs[tab.id]`) — the
 * work a bulk close (window, split panel, tab group) would silently discard.
 * Editor tabs carry no backend session, so the live-session checks
 * above never see them; every bulk close must ask this separately.
 */
export function dirtyEditorTabs<T extends Pick<TerminalTab, "id">>(
  tabs: ReadonlyArray<T>,
  editorDirtyTabs: Readonly<Record<string, boolean>>
): T[] {
  return tabs.filter((tab) => editorDirtyTabs[tab.id] === true);
}

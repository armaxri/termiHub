/**
 * Close-with-live-tabs classification (#1903, epic #1899).
 *
 * When a native window that still owns live sessions is closed, termiHub must
 * not silently kill those sessions. Each owned session is classified by whether
 * closing would lose it:
 *
 * - **persistent / agent** sessions (`persistentConnectionId` set) **detach** —
 *   the backend process keeps running and can be re-attached later, so nothing
 *   is lost;
 * - **non-persistent** sessions (local shell, serial, one-shot SSH, …) would be
 *   **terminated**;
 * - a connection that is still **starting** (#5112) is ended too, so it is
 *   listed with the terminate outcome rather than skipped;
 * - by the one close rule (`tabSessionLiveness`, #8643), a direct link that is
 *   reconnecting and a session that exited end nothing and are left out, and
 *   an agent session that is reconnecting is ended with an unknown activity
 *   (the marks from before the drop do not count);
 * - a session another window or termiHub took over keeps running there and is
 *   left out (#9027).
 *
 * The decision surface (`CloseWindowDecisionDialog`) appears only when something
 * would actually be lost — i.e. at least one `terminate`. See
 * `docs/architecture/frontend.md#multiple-windows`.
 */

import type { CommandActivity } from "@/services/commandMarks";
import { quoteName } from "@/utils/joinWords";
import { paneSessionCloseOutcome } from "@/utils/paneSessionCloseCopy";
import { withPaneTransfer } from "@/utils/paneSessionTransfer";
import { paneSessionKind, type TabSessionLiveness } from "@/utils/tabLiveSession";
import type { TerminalTab } from "@/types/terminal";
import type {
  QuitWindowLosses,
  WindowCloseRequest,
  WindowCloseSessionActivity,
  WindowCloseSessionRow,
} from "@/types/window";

/** What the decision dialog answers: a window close, an app quit or a restart (#8569). */
export type WindowCloseMode = NonNullable<WindowCloseRequest["mode"]>;

/** The words the decision dialog uses for one {@link WindowCloseMode}. */
export interface WindowCloseWords {
  /** The dialog title: `Close this window?`, `Quit termiHub?`. */
  title: string;
  /** The verb on the buttons: `Close`, `Quit`, `Restart and update`. */
  verb: string;
  /** The verb inside a sentence: `closing`, `quitting`, `restarting`. */
  doing: string;
  /**
   * The plain verb, `Close`, `Quit`, `Restart`: for a button that has to stay
   * short beside "Save all and …" (#9148, #9151).
   */
  short: string;
}

const WINDOW_CLOSE_WORDS: Record<WindowCloseMode, WindowCloseWords> = {
  close: { title: "Close this window?", verb: "Close", doing: "closing", short: "Close" },
  quit: { title: "Quit termiHub?", verb: "Quit", doing: "quitting", short: "Quit" },
  // A restart termiHub starts asks the same question as a quit (#8569).
  restartToUpdate: {
    title: "Restart termiHub to update?",
    verb: "Restart and update",
    doing: "restarting",
    short: "Restart",
  },
  restoreAndRestart: {
    title: "Restore and restart termiHub?",
    verb: "Restore and restart",
    doing: "restarting",
    short: "Restart",
  },
  undoRestoreAndRestart: {
    title: "Undo the restore and restart termiHub?",
    verb: "Undo and restart",
    doing: "restarting",
    short: "Restart",
  },
  restartToRecover: {
    title: "Restart termiHub?",
    verb: "Restart",
    doing: "restarting",
    short: "Restart",
  },
};

/**
 * The dialog's words for `mode` (#8569). `true` and `false` stand for a quit
 * and a window close, as the callers that only know those two pass them.
 */
export function windowCloseWords(mode: WindowCloseMode | boolean | undefined): WindowCloseWords {
  if (mode === true) return WINDOW_CLOSE_WORDS.quit;
  if (mode === false || mode === undefined) return WINDOW_CLOSE_WORDS.close;
  return WINDOW_CLOSE_WORDS[mode];
}

/** Whether `mode` answers an app-wide quit or restart rather than one window's close. */
export function windowCloseIsAppWide(mode: WindowCloseMode | undefined): boolean {
  return mode !== undefined && mode !== "close";
}

/**
 * The request the decision dialog shows (#9150): this window's own, and when
 * other windows sent what they would lose to the quit this window leads, a
 * quit request even when this window itself loses nothing, so their losses
 * are asked about here in one dialog. A close of this window stays as it is
 * until no quit lists other windows. `null` when nothing is to be decided.
 */
export function quitDialogRequest(
  own: WindowCloseRequest | null,
  others: readonly QuitWindowLosses[]
): WindowCloseRequest | null {
  if (others.length === 0) return own;
  if (own && windowCloseIsAppWide(own.mode)) return own;
  return { sessions: [], otherWindows: [], mode: others[0]?.request.mode ?? "quit" };
}

/**
 * Classify the live (session-bearing) tabs of a window into per-session close
 * outcomes, plus the tabs whose connection is still starting.
 *
 * Mirrors the teardown rule used when the app closes all sessions: a tab with a
 * `persistentConnectionId` detaches (keeps running); every other live tab would
 * be terminated.
 *
 * With `activityOf`, each session that would be terminated also says what runs
 * in it (#6805): `tabCommandActivity` with the foreground probe's answers.
 *
 * A tab whose `create_connection` is still in flight has no `sessionId` yet but
 * holds a connection the user asked for (#5112). When its id is in
 * `startingTabIds` it is listed as `starting` with the `terminate` outcome: the
 * close ends it, and a connection that finishes starting afterwards is closed
 * at once. Any other tab without a `sessionId` is ignored (nothing to lose).
 *
 * With `livenessOf` (#8643, the store passes `tabSessionLiveness`), a
 * non-persistent tab is listed by the one close rule the tab and bulk closes
 * use: `live` is ended with its activity, `agentReconnecting` is ended with an
 * `unknown` activity, `created` (a tab with its `sessionId` whose `connected`
 * fold is still on its way, #9636, #9640) is ended with an `unknown` activity,
 * a `connecting` tab only as a starting row, and `reconnecting` / `takenOver` /
 * `none` not at all. Every tab with a `sessionId` that a close ends is listed.
 */
export function classifyWindowCloseSessions(
  tabs: TerminalTab[],
  startingTabIds: ReadonlySet<string> = new Set(),
  activityOf?: (tabId: string) => CommandActivity,
  livenessOf?: (tab: TerminalTab) => TabSessionLiveness
): WindowCloseSessionRow[] {
  return tabs.flatMap((tab): WindowCloseSessionRow[] => {
    const display = {
      tabId: tab.id,
      title: tab.title,
      connectionType: tab.connectionType,
      contentType: tab.contentType,
    };
    const liveness = !tab.persistentConnectionId ? livenessOf?.(tab) : undefined;
    // A taken-over session keeps running in the window or termiHub that
    // controls it (#9027): this close ends nothing there.
    if (liveness === "reconnecting" || liveness === "none" || liveness === "takenOver") return [];
    // A connect still in flight here is listed as its starting row below, even
    // when the tab still carries the id of an earlier session (#5112). A tab
    // whose connect finished but still reads connecting is `created` (#9640).
    if (tab.sessionId && liveness !== "connecting") {
      if (tab.persistentConnectionId) {
        return [{ ...display, sessionId: tab.sessionId, outcome: "detach" }];
      }
      // Its marks are not settled (`created`) or date from before the drop.
      if (liveness === "agentReconnecting" || liveness === "created") {
        return [
          {
            ...display,
            sessionId: tab.sessionId,
            outcome: "terminate",
            ...(activityOf ? { activity: { state: "unknown" as const } } : {}),
          },
        ];
      }
      return [
        {
          ...display,
          sessionId: tab.sessionId,
          outcome: "terminate",
          ...(activityOf ? { activity: sessionActivity(activityOf(tab.id)) } : {}),
          ...withPaneTransfer(tab),
        },
      ];
    }
    if (startingTabIds.has(tab.id)) {
      return [{ ...display, sessionId: null, starting: true, outcome: "terminate" }];
    }
    return [];
  });
}

/** A session's activity as a close row shows it (#6805). */
export function sessionActivity(activity: CommandActivity): WindowCloseSessionActivity {
  if (activity.state === "running") return { state: "running", program: activity.command };
  return { state: activity.state };
}

/**
 * Whether every session these rows would end is known to sit idle at its
 * prompt (#6805): then, under the "Only when a program is running" choice, the
 * window closes without the dialog, as a tab, panel or tab group of idle
 * prompts does (#6751). A session whose activity is unknown, a connection still
 * starting and a window that ends nothing all answer `false`.
 */
export function windowCloseEndsOnlyIdleSessions(sessions: WindowCloseSessionRow[]): boolean {
  const ended = sessions.filter((s) => s.starting || s.outcome === "terminate");
  return ended.length > 0 && ended.every((s) => !s.starting && s.activity?.state === "idle");
}

/**
 * Whether closing a window with these classified sessions would lose data —
 * true when at least one session would be terminated. Drives the "raise the
 * dialog only when something is lost" branch: an empty or all-persistent window
 * closes without a prompt.
 */
export function windowCloseWouldLoseData(sessions: WindowCloseSessionRow[]): boolean {
  return sessions.some((session) => session.outcome === "terminate");
}

/** A row's activity as a short label (`running "make"`, `idle`), or `null` when unknown. */
export function windowCloseActivityLabel(session: WindowCloseSessionRow): string | null {
  const activity = session.activity;
  if (activity?.state === "running") {
    return activity.program ? `running ${quoteName(activity.program)}` : "running a program";
  }
  return activity?.state === "idle" ? "idle" : null;
}

/** `1 session` / `2 sessions`, `1 editor` / `2 editors`. */
function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * The destructive button's label, naming everything it destroys (#6889):
 * `Close, end 1 session and discard 2 editors`, `Quit and end 2 sessions`,
 * `Close and discard 1 editor`. A restart's verb already holds an "and"
 * (#8569), so it takes a comma: `Restart and update, end 1 session`. `null`
 * when it ends, disconnects and discards nothing. With `short`, the plain verb
 * leads (`Restart, end 1 session`), so it fits one row beside "Save all and
 * restart" (#9151); the dialog's title names the restart.
 *
 * `disconnectedSessions` counts the sessions that only disconnect, a remote
 * desktop or a file browser (#9592): nothing ends on the remote, so the label
 * does not count them as ended: `Quit, end 1 session and disconnect 1`,
 * `Close and disconnect 2 sessions`.
 */
export function windowCloseEndLabel(
  mode: WindowCloseMode | boolean,
  endedSessions: number,
  discardedEditors: number,
  short = false,
  disconnectedSessions = 0
): string | null {
  const words = windowCloseWords(mode);
  const verb = short ? words.short : words.verb;
  const parts: string[] = [];
  if (endedSessions > 0) parts.push(`end ${counted(endedSessions, "session")}`);
  if (disconnectedSessions > 0) {
    // After "end 1 session" the noun is not said again: "and disconnect 1".
    parts.push(
      endedSessions > 0
        ? `disconnect ${disconnectedSessions}`
        : `disconnect ${counted(disconnectedSessions, "session")}`
    );
  }
  if (discardedEditors > 0) parts.push(`discard ${counted(discardedEditors, "editor")}`);
  if (parts.length === 0) return null;
  const last = parts[parts.length - 1];
  const list = parts.length === 1 ? last : `${parts.slice(0, -1).join(", ")} and ${last}`;
  if (parts.length > 1) return `${verb}, ${list}`;
  return verb.includes(" and ") ? `${verb}, ${list}` : `${verb} and ${list}`;
}

/**
 * Whether closing only disconnects this session row (#9592): a live remote
 * desktop or file browser, whose programs and files on the remote stay. Its
 * pill takes the disconnect glyph, and the destructive button counts it apart
 * from the sessions it ends. A connection still starting is ended, and a
 * persistent session detaches, so neither counts.
 */
export function windowCloseRowDisconnects(
  session: Pick<WindowCloseSessionRow, "contentType" | "outcome" | "starting">
): boolean {
  return (
    !session.starting &&
    session.outcome !== "detach" &&
    paneSessionKind(session.contentType) !== null
  );
}

/**
 * What a background session does when its tab closes or termiHub quits. The
 * quit dialog's detach pill and the reopen-tabs prompt's marker (#7081) both
 * say it, so the two read the same.
 */
export const KEEPS_IN_BACKGROUND = "Keeps in background";

/**
 * A session row's outcome when the user closes (#6889): `Ends — running
 * "make"`, `Ends — idle prompt`, `Ends`, or `Keeps in background` for a
 * persistent session that detaches. A remote desktop or a file browser only
 * disconnects, and its row says so (#9542, #9550), naming an upload the
 * close stops (#9557). A connection still
 * starting has its own label in the dialog.
 */
export function windowCloseRowOutcome(session: WindowCloseSessionRow): string {
  if (session.outcome === "detach") return KEEPS_IN_BACKGROUND;
  const pane = paneSessionKind(session.contentType);
  if (pane) return paneSessionCloseOutcome(pane, session.paneTransfer);
  if (session.activity?.state === "idle") return "Ends — idle prompt";
  const activity = windowCloseActivityLabel(session);
  return activity ? `Ends — ${activity}` : "Ends";
}

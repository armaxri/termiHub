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
import type { TabSessionLiveness } from "@/utils/tabLiveSession";
import { joinWords, quoteName } from "@/utils/joinWords";
import type { TerminalTab } from "@/types/terminal";
import type {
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
}

const WINDOW_CLOSE_WORDS: Record<WindowCloseMode, WindowCloseWords> = {
  close: { title: "Close this window?", verb: "Close", doing: "closing" },
  quit: { title: "Quit termiHub?", verb: "Quit", doing: "quitting" },
  // A restart termiHub starts asks the same question as a quit (#8569).
  restartToUpdate: {
    title: "Restart termiHub to update?",
    verb: "Restart and update",
    doing: "restarting",
  },
  restoreAndRestart: {
    title: "Restore and restart termiHub?",
    verb: "Restore and restart",
    doing: "restarting",
  },
  undoRestoreAndRestart: {
    title: "Undo the restore and restart termiHub?",
    verb: "Undo and restart",
    doing: "restarting",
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
 * `unknown` activity, a `connecting` tab only as a starting row, and
 * `reconnecting` / `takenOver` / `none` not at all.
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
    if (tab.sessionId && liveness !== "connecting") {
      if (tab.persistentConnectionId) {
        return [{ ...display, sessionId: tab.sessionId, outcome: "detach" }];
      }
      if (liveness === "agentReconnecting") {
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
        },
      ];
    }
    if (startingTabIds.has(tab.id)) {
      return [{ ...display, sessionId: null, starting: true, outcome: "terminate" }];
    }
    return [];
  });
}

function sessionActivity(activity: CommandActivity): WindowCloseSessionActivity {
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

/**
 * What runs in the sessions a window close would end, for the decision dialog
 * (#6805): `1 program is still running ("make") and 2 sessions sit idle at the
 * prompt.` Sessions whose activity is unknown are left out; `null` when no
 * ended session's activity is known.
 */
export function windowCloseActivitySentence(sessions: WindowCloseSessionRow[]): string | null {
  const ended = sessions.filter((s) => !s.starting && s.outcome === "terminate");
  const programs = ended.flatMap((s) => (s.activity?.state === "running" ? [s.activity] : []));
  const idle = ended.filter((s) => s.activity?.state === "idle").length;
  if (programs.length === 0 && idle === 0) return null;
  const parts: string[] = [];
  if (programs.length > 0) {
    const names = [...new Set(programs.flatMap((p) => (p.program ? [quoteName(p.program)] : [])))];
    parts.push(
      `${programs.length} ${programs.length === 1 ? "program is" : "programs are"} still running` +
        (names.length > 0 ? ` (${joinWords(names)})` : "")
    );
  }
  if (idle > 0)
    parts.push(`${idle} ${idle === 1 ? "session sits" : "sessions sit"} idle at the prompt`);
  return `${joinWords(parts)}.`;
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
 * What closing (or quitting) does to the window's sessions, in one sentence
 * (#6889): `Closing ends 1 and keeps 1 in the background, and stops 1
 * automation.` A persistent session detaches and goes on in the background;
 * "running" is kept for programs only, so the two are never confused.
 */
export function windowCloseOutcomeSentence(
  sessions: ReadonlyArray<WindowCloseSessionRow>,
  runs: number,
  mode: WindowCloseMode | boolean
): string {
  const kept = sessions.filter((s) => !s.starting && s.outcome === "detach").length;
  const ended = sessions.length - kept;
  const all = (n: number) => n === sessions.length;
  const does = [
    ...(ended > 0 ? [`ends ${all(ended) ? (ended === 1 ? "it" : "them") : ended}`] : []),
    ...(kept > 0
      ? [`keeps ${all(kept) ? (kept === 1 ? "it" : "them") : kept} in the background`]
      : []),
    ...(runs > 0 ? [`stops ${counted(runs, "automation")}`] : []),
  ];
  const doing = windowCloseWords(mode).doing;
  return `${doing.charAt(0).toUpperCase()}${doing.slice(1)} ${joinWords(does)}.`;
}

/**
 * The destructive button's label, naming everything it destroys (#6889):
 * `Close, end 1 session and discard 2 editors`, `Quit and end 2 sessions`,
 * `Close and discard 1 editor`. A restart's verb already holds an "and"
 * (#8569), so it takes a comma: `Restart and update, end 1 session`. `null`
 * when it ends and discards nothing.
 */
export function windowCloseEndLabel(
  mode: WindowCloseMode | boolean,
  endedSessions: number,
  discardedEditors: number
): string | null {
  const verb = windowCloseWords(mode).verb;
  const end = endedSessions > 0 ? `end ${counted(endedSessions, "session")}` : null;
  const discard = discardedEditors > 0 ? `discard ${counted(discardedEditors, "editor")}` : null;
  if (end && discard) return `${verb}, ${end} and ${discard}`;
  const one = end ?? discard;
  if (one) return verb.includes(" and ") ? `${verb}, ${one}` : `${verb} and ${one}`;
  return null;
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
 * persistent session that detaches. A connection still starting has its own
 * label in the dialog.
 */
export function windowCloseRowOutcome(session: WindowCloseSessionRow): string {
  if (session.outcome === "detach") return KEEPS_IN_BACKGROUND;
  if (session.activity?.state === "idle") return "Ends — idle prompt";
  const activity = windowCloseActivityLabel(session);
  return activity ? `Ends — ${activity}` : "Ends";
}

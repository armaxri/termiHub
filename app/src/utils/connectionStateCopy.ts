/**
 * One wording for connection states (#6159).
 *
 * The sidebar, tabs, the status bar, overlays and toasts all say a
 * connection's state with these words, so a dropped link reads the same
 * wherever it shows. The words live in the message catalog; this module is
 * the one way to reach them. `docs/copy-style.md` ("Connection states") is the
 * spec, and `connectionStateCopy.test.ts` fails when a surface types its own.
 *
 * Why a connect failed is not a state word: an agent row says it with
 * {@link agentFailureReason} (`app/src/components/Sidebar/agentFailureReason.ts`),
 * a terminal with its failure screen.
 */
import { t, tf } from "@/i18n/catalog";
import type { GraphicalSessionState } from "@/types/remoteDesktop";
import type { GraphicalStep } from "@/components/RemoteDesktop/graphicalStages";
import type { StepId } from "@/utils/connectStages";

/** The states a connection or session can be in, as the user reads them. */
export type ConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "failed"
  | "ended"
  | "notConnected";

/** The states an overlay, banner or toast puts in its heading. */
export type ConnectionHeadingState = "connecting" | "reconnecting" | "failed" | "ended";

/** The verbs: one per state that offers something to do. */
export type ConnectionVerb = "connect" | "abort" | "retry" | "reconnect" | "stopReconnecting";

const WORD_IDS = {
  connecting: "connection.state.connecting",
  connected: "connection.state.connected",
  reconnecting: "connection.state.reconnecting",
  failed: "connection.state.failed",
  ended: "connection.state.ended",
  notConnected: "connection.state.notConnected",
} as const satisfies Record<ConnectionState, string>;

const HEADING_IDS = {
  connecting: "connection.heading.connecting",
  reconnecting: "connection.heading.reconnecting",
  failed: "connection.heading.failed",
  ended: "connection.heading.ended",
} as const satisfies Record<ConnectionHeadingState, string>;

const VERB_IDS = {
  connect: "connection.verb.connect",
  abort: "connection.verb.abort",
  retry: "connection.verb.retry",
  reconnect: "connection.verb.reconnect",
  stopReconnecting: "connection.verb.stopReconnecting",
} as const satisfies Record<ConnectionVerb, string>;

const VERB_FOR_STATE: Record<ConnectionState, ConnectionVerb | null> = {
  connecting: "abort",
  connected: null,
  reconnecting: "stopReconnecting",
  failed: "retry",
  ended: "reconnect",
  notConnected: "connect",
};

/** The state's word, for a status dot, a tooltip or an accessible name. */
export function connectionStateWord(state: ConnectionState): string {
  return t(WORD_IDS[state]);
}

/**
 * "Process exited": a session whose process ended on its own (#5955), which is
 * no lost connection. The tab mark and the sidebar row say it alike (#7495).
 */
export function processExitedWord(): string {
  return t("drop.end.exitedNoCode");
}

/** The heading an overlay, banner or toast shows while the state lasts. */
export function connectionStateHeading(state: ConnectionHeadingState): string {
  return t(HEADING_IDS[state]);
}

/**
 * The reconnecting heading with its cause first when it is known (#7125):
 * "Connection timed out — reconnecting…"; plain "Reconnecting…" without one.
 */
export function reconnectingHeadingWithCause(cause?: string | null): string {
  const given = cause?.trim().replace(/\.+$/, "");
  return given
    ? tf("connection.heading.reconnectingCause", { cause: given })
    : connectionStateHeading("reconnecting");
}

/**
 * The heading of a busy connect screen, naming what it connects to:
 * "Connecting to db", or "Reconnecting to db" on a retry. A session that
 * starts a shell (`startsShell`: a local shell, WSL, a shell in a running
 * container) reads "Starting Zsh…" / "Restarting Zsh…" instead (#8755).
 */
export function busyConnectHeading(target: string, retrying: boolean, startsShell = false): string {
  if (startsShell) {
    return tf(
      retrying ? "connection.heading.restartingTarget" : "connection.heading.startingTarget",
      {
        target,
      }
    );
  }
  return `${connectionStateWord(retrying ? "reconnecting" : "connecting")} to ${target}`;
}

/** A connect stage a busy screen can be on: a terminal's or a remote desktop's. */
export type ConnectHeadingStage = StepId | GraphicalStep;

/**
 * The headline of a first connect on `stage`, so it never contradicts the
 * stepper beneath it (#5836, #9389): "Connecting to db…" up to and including
 * the Connect step, "Signing in to db…" on Host key and Authenticate, and
 * "Starting shell on db…" on Shell. A session that starts a shell itself
 * (`startsShell`) reads "Starting Zsh…" throughout (#8755). Terminals and
 * remote desktops both head their connect screen and announce it with this.
 */
export function connectStageHeading(
  target: string,
  stage: ConnectHeadingStage | undefined,
  startsShell = false
): string {
  if (!startsShell) {
    switch (stage) {
      case "hostKey":
      case "authenticate":
        return tf("connection.heading.signingInTarget", { target });
      case "shell":
        return tf("connection.heading.startingShellOn", { target });
    }
  }
  const heading = busyConnectHeading(target, false, startsShell);
  return heading.endsWith("…") ? heading : `${heading}…`;
}

/** A verb's label. */
export function connectionVerb(verb: ConnectionVerb): string {
  return t(VERB_IDS[verb]);
}

/** The one verb a state offers, or `null` when there is nothing to do. */
export function verbForState(state: ConnectionState): ConnectionVerb | null {
  return VERB_FOR_STATE[state];
}

/**
 * A remote-desktop (RDP / VNC) session's state in the shared words (#7112), so
 * its tab mark and status-bar segment read like a terminal's. Signing in is
 * still connecting; a resize keeps the session up; every way a session that
 * was up can stop (dropped, closed by the server, closed here) is "ended".
 */
export function graphicalConnectionState(
  state: GraphicalSessionState
): Exclude<ConnectionState, "notConnected"> {
  switch (state) {
    case "connecting":
    case "authenticating":
      return "connecting";
    case "active":
    case "resizing":
      return "connected";
    case "reconnecting":
      return "reconnecting";
    case "connectFailed":
    case "authFailed":
      return "failed";
    case "disconnected":
    case "serverClosed":
    case "closed":
      return "ended";
  }
}

/** Who or what ended a session that was up (#7113). */
export type SessionEndedBy = "user" | "server" | "lost";

const ENDED_CAUSE_IDS = {
  user: "drop.cause.user",
  // The server ended the session on purpose (a remote desktop's logoff or an
  // admin disconnect, #8279): not a terminal's "The server closed the
  // connection.", a link closing under the session, which draws wifi-off.
  server: "drop.cause.serverEnded",
  lost: "drop.cause.lost",
} as const satisfies Record<SessionEndedBy, string>;

/** The same causes naming the host they ended on (#8478). */
const ENDED_CAUSE_HOST_IDS = {
  user: "drop.cause.userHost",
  server: "drop.cause.serverEndedHost",
  lost: "drop.cause.lostHost",
} as const satisfies Record<SessionEndedBy, string>;

/**
 * The cause line under a "Session ended" heading (#7113): the one heading for
 * every ended state, with the reason in the line below it. A reason the
 * server or backend gave (such as "The user logged off.") wins; without one,
 * the cause says who ended it, naming `host` when given.
 */
export function sessionEndedCause(
  by: SessionEndedBy,
  reason?: string | null,
  host?: string
): string {
  const given = reason?.trim();
  if (given) return given;
  // Named, the cause says which session ended when several tabs show one (#8478).
  return host ? tf(ENDED_CAUSE_HOST_IDS[by], { host }) : t(ENDED_CAUSE_IDS[by]);
}

/**
 * Words the app no longer uses for a state (#6159): a drop is "Reconnecting…"
 * while it is retried and "Session ended" after; an agent that went down reads
 * "Connection failed". `connectionStateCopy.test.ts` keeps them out of `app/src/`.
 */
export const RETIRED_CONNECTION_STATE_WORDS = [
  "Connection lost",
  "Connection lost — reconnecting…",
  "Disconnected",
  "Session disconnected",
  "Session ended by the server",
] as const;

/**
 * The files that show a connection's state, relative to `app/src/`. Each takes its
 * words from this module; the test checks that every one imports it.
 */
export const CONNECTION_STATE_SURFACES = [
  // Sidebar
  "components/Sidebar/AgentNode/agentRowPresentation.ts",
  // The header action and its menu item both read agentRowAction.ts.
  "components/Sidebar/AgentNode/agentRowAction.ts",
  "components/Sidebar/AgentNode/AgentNodeIdleHint.tsx",
  "components/Sidebar/AgentNode/AgentSessionGroups.tsx",
  "components/Sidebar/AgentNode/AgentSessionRow.tsx",
  "components/Sidebar/ConnectionPathDialog.tsx",
  "components/Sidebar/FavoriteRow.tsx",
  // Tabs and the terminal's overlays
  "components/Terminal/Tab.tsx",
  "components/Terminal/TerminalConnectionOverlay.tsx",
  "components/Terminal/TerminalReconnectStrip.tsx",
  "components/Terminal/TerminalDisconnectOverlay.tsx",
  "components/Terminal/TerminalViewModeBanner.tsx",
  "components/Terminal/ConnectFailure.tsx",
  // The agent placeholder tab (#9386) says its state through agentErrorTabCause.ts
  // and the shared failure screen; AgentErrorTab.tsx itself names no state.
  "components/Terminal/agentErrorTabCause.ts",
  "components/Terminal/AgentSetupTabStrip.tsx",
  "components/Terminal/FileBrowserTab.tsx",
  "components/Terminal/dropCopy.ts",
  "components/ui/ConnectProgress.tsx",
  "components/RemoteDesktop/RemoteDesktopOverlay.tsx",
  // Status bar
  "components/StatusBar/StatusBar.tsx",
  // Toasts and the labels behind dots
  "utils/connectSavedConnection.ts",
  "components/ConnectionEditor/testResultCopy.ts",
  "utils/classifyAgentError.ts",
  "utils/statusLabel.ts",
  "utils/reconnectStatus.ts",
  "themes/colorTokens.ts",
  "components/Automations/RunTargetsDialog.tsx",
  // The remote file editor's link badge (#7097)
  "components/FileEditor/remoteEditorSafety.ts",
  // The session-link notice: the file browser's line, the transfer view's remote
  // pane and the remote editor's banner (#9601)
  "components/SessionLink/sessionLinkNotice.tsx",
] as const;

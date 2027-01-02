import { Plus } from "lucide-react";

import { Button, PANE_NOTICE_ICON_SIZE, PaneNotice, type PaneNoticeTone } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { SESSION_END_ICONS } from "@/components/Terminal/sessionEndIcons";
import { START_NEW_SHELL_LABEL } from "@/components/Terminal/terminalTabMenuItems";
import { connectionLostReason, type RemoteLink } from "@/components/FileEditor/remoteEditorSafety";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { connectionStateHeading, connectionVerb, verbForState } from "@/utils/connectionStateCopy";
import type { TransferEntry } from "@/types/transfer";
import { linkWaitingTransfersText } from "./linkWaitingTransfers";

/**
 * The parts of the notice a surface shows while its remote session is down or
 * reconnecting: the remote file editor's banner (#7097, #8314) and the sidebar
 * file browser's line (#8930) draw the same glyph, heading, tone and button
 * from here, so a dropped session reads and recovers the same in both.
 * The file browser and the transfer view's remote pane (#8938) show the whole
 * line as {@link SessionLinkLine}.
 *
 * The heading and the button's verb are the terminal's own (#9601): they come
 * from `connectionStateCopy` for the link's state, so a failed session reads
 * "Connection failed" with Retry and an ended one "Session ended" with
 * Reconnect, in the terminal and beside it alike.
 */

/** A link that is down for good or for now: everything but `up`. */
export type SessionLinkState = Exclude<RemoteLink, "up">;

/** A link that is down and waits for the user: `failed` or `ended`. */
export type SessionLinkDownState = Exclude<SessionLinkState, "reconnecting">;

/** The terminal's icon for a dropped link. */
const LinkLostIcon = SESSION_END_ICONS.link;

/** The notice's glyph: the dropped link, as the terminal draws it (not Disconnect). */
export function SessionLinkIcon({ testId }: { testId: string }) {
  return <LinkLostIcon size={PANE_NOTICE_ICON_SIZE} data-testid={testId} />;
}

/**
 * "Reconnecting to box…" while it reconnects; else the terminal's heading for
 * the state (#9601): "Connection failed" or "Session ended".
 */
export function sessionLinkHeading(link: SessionLinkState, host: string | null): string {
  return link === "reconnecting"
    ? `Reconnecting to ${host ?? "the server"}…`
    : connectionStateHeading(link);
}

/** The verb that brings a down link back, as the terminal offers it: Retry or Reconnect. */
export function sessionLinkVerb(link: SessionLinkDownState): string {
  // Both down states offer a verb; the fallback only keeps the type honest.
  return connectionVerb(verbForState(link) ?? "reconnect");
}

/** What the verb acts on, for a tooltip or a hint: "Retry the connection", "Reconnect the session". */
export function sessionLinkAction(link: SessionLinkDownState): string {
  return link === "failed"
    ? `${sessionLinkVerb(link)} the connection`
    : `${sessionLinkVerb(link)} the session`;
}

/**
 * The heading of a session lost for good (#8996): the link came back or ended,
 * but its live session cannot be resumed, so Reconnect would not bring it back.
 */
export function sessionLostHeading(host: string | null): string {
  return `The session on ${host ?? "the server"} can't be resumed.`;
}

/** A running reconnect is a warning; a lost link a failure (#7097). */
export function sessionLinkTone(link: SessionLinkState): {
  tone: PaneNoticeTone;
  variant: "reconnecting" | "down";
} {
  return link === "reconnecting"
    ? { tone: "warning", variant: "reconnecting" }
    : { tone: "error", variant: "down" };
}

/** Props for {@link SessionReconnectButton}. */
export interface SessionReconnectButtonProps {
  /** The link's state, which names the button: Retry when failed, Reconnect when ended. */
  link: SessionLinkDownState;
  onClick: () => void;
  /** What works again once the session is back, ending the tooltip: "browse and make changes". */
  purpose: string;
  /**
   * What runs once the session is back, joined to the verb (#10112): "save"
   * reads "Reconnect and save" and says so in the tooltip. Omitted, the
   * button is the bare verb.
   */
  then?: string;
  testId: string;
}

/**
 * The terminal's action for the link's state (#8314, #9601) as the notice's
 * primary button: Retry for a failed connection, Reconnect for an ended
 * session. It runs the terminal's own reconnect, so one click clears both.
 */
export function SessionReconnectButton({
  link,
  onClick,
  purpose,
  then,
  testId,
}: SessionReconnectButtonProps) {
  return (
    <Button
      variant="primary"
      size="sm"
      icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
      onClick={onClick}
      tooltip={
        then
          ? `${sessionLinkAction(link)}, then ${purpose}`
          : `${sessionLinkAction(link)} so you can ${purpose}`
      }
      data-testid={testId}
    >
      {then ? `${sessionLinkVerb(link)} and ${then}` : sessionLinkVerb(link)}
    </Button>
  );
}

/** Props for {@link SessionNewShellButton}. */
export interface SessionNewShellButtonProps {
  onClick: () => void;
  /**
   * The shared tooltip, naming what works again once the new shell runs. It
   * goes to the `Button`'s `tooltip`, so it also shows on keyboard focus (#9878).
   */
  tooltip: string;
  testId: string;
}

/**
 * "Start new shell", the terminal's session-lost action (#2512), as the
 * notice's primary button when the session is lost for good (#8996).
 */
export function SessionNewShellButton({ onClick, tooltip, testId }: SessionNewShellButtonProps) {
  return (
    <Button
      variant="primary"
      size="sm"
      icon={<Plus size={ICON_SIZE.sm} />}
      onClick={onClick}
      tooltip={tooltip}
      data-testid={testId}
    >
      {START_NEW_SHELL_LABEL}
    </Button>
  );
}

/**
 * Why a change action is disabled while the session is down or reconnecting
 * (#8930): what happened to the link, then what it waits for. A disabled
 * menu's note and a refused key or drag say it. A down link names the
 * terminal's verb for its state (#9601); a session lost for good (#8996) names
 * the new shell.
 */
export function sessionLinkChangesUnavailable(
  link: SessionLinkState,
  host: string | null,
  lost = false
): string {
  if (link === "reconnecting") {
    return `${sessionLinkHeading(link, host)} Changes wait until it is back.`;
  }
  if (lost) return `${sessionLostHeading(host)} Start a new shell to make changes.`;
  return `${connectionLostReason(host)} ${sessionLinkVerb(link)} to make changes.`;
}

/** Props for {@link SessionLinkLine}. */
export interface SessionLinkLineProps {
  /** The session's link; the line shows only while it is not `up`. */
  link: SessionLinkState;
  /** The host the session reaches, named under the heading. */
  host: string | null;
  /**
   * Reconnect the session, the terminal's own reconnect; `null` offers no
   * button (reconnecting, or lost for good).
   */
  reconnect: (() => void) | null;
  /**
   * Start a new shell in the owning tab; set when the session is lost for good
   * (#8996). The line then says so and offers this in place of Reconnect.
   */
  startNewShell?: (() => void) | null;
  /**
   * The session's transfers that wait for the connection (#9131), named in
   * the line (see `linkWaitingTransfers`). Omitted or empty: no line.
   */
  waitingTransfers?: readonly TransferEntry[];
  /**
   * Root of the line's test ids (`<prefix>-link-banner`, `<prefix>-link-reconnect`,
   * `<prefix>-link-new-shell`, `<prefix>-link-transfers`).
   */
  testIdPrefix: string;
}

/**
 * The line a file listing shows under its toolbar while its session is down
 * or reconnecting (#8930, #8938): "Reconnecting to box…", or the terminal's
 * heading for the state ("Connection failed", "Session ended") with "The
 * connection to box was lost.", what the list shows meanwhile, and the
 * terminal's verb (Retry or Reconnect, #9601), which brings back the terminal
 * and this list in one click. A session lost
 * for good (#8996) says it can't be resumed and offers "Start new shell", the
 * terminal's own next step. The sidebar file browser and the transfer view's
 * remote pane render this one line; while it shows, their listing error leaves
 * out a lost connection, so the cause is named once. It names the session's
 * transfers that wait for the connection, which resume once it is back
 * (#9131).
 */
export function SessionLinkLine({
  link,
  host,
  reconnect,
  startNewShell,
  waitingTransfers = [],
  testIdPrefix,
}: SessionLinkLineProps) {
  // Lost for good: the new shell is the way back, so it replaces Reconnect.
  const newShell = link !== "reconnecting" ? (startNewShell ?? null) : null;
  const lost = newShell !== null;
  const transfers = linkWaitingTransfersText(waitingTransfers);
  let subheading: string;
  if (link === "reconnecting") subheading = "Changes wait until it is back.";
  else if (lost) {
    subheading =
      "The list shows the last known contents. Start a new shell to browse and make changes.";
  } else {
    // The same verb as the terminal's banner, and one click clears both (#9601).
    subheading = `${connectionLostReason(host)} The list shows the last known contents. ${sessionLinkVerb(link)} restores the session's tab and this list.`;
  }
  return (
    <PaneNotice
      placement="stacked"
      {...sessionLinkTone(link)}
      data-testid={`${testIdPrefix}-link-banner`}
      icon={<SessionLinkIcon testId={`${testIdPrefix}-link-banner-icon`} />}
      heading={lost ? sessionLostHeading(host) : sessionLinkHeading(link, host)}
      subheading={subheading}
      announce="polite"
      liveTestId={`${testIdPrefix}-link-banner-live`}
      autoFocusPrimaryAction={false}
      actions={
        newShell ? (
          <SessionNewShellButton
            onClick={newShell}
            tooltip="Start a new shell in the session's tab so you can browse and make changes"
            testId={`${testIdPrefix}-link-new-shell`}
          />
        ) : (
          reconnect &&
          link !== "reconnecting" && (
            <SessionReconnectButton
              link={link}
              onClick={reconnect}
              purpose="browse and make changes"
              testId={`${testIdPrefix}-link-reconnect`}
            />
          )
        )
      }
    >
      {transfers && (
        <p className="ui-pane-notice__subheading" data-testid={`${testIdPrefix}-link-transfers`}>
          {transfers}
        </p>
      )}
    </PaneNotice>
  );
}

import { Plus } from "lucide-react";

import { Button, PANE_NOTICE_ICON_SIZE, PaneNotice, type PaneNoticeTone } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { SESSION_END_ICONS } from "@/components/Terminal/sessionEndIcons";
import { START_NEW_SHELL_LABEL } from "@/components/Terminal/terminalTabMenuItems";
import { connectionLostReason, type RemoteLink } from "@/components/FileEditor/remoteEditorSafety";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import type { TransferEntry } from "@/types/transfer";
import { linkWaitingTransfersText } from "./linkWaitingTransfers";

/**
 * The parts of the notice a surface shows while its remote session is down or
 * reconnecting: the remote file editor's banner (#7097, #8314) and the sidebar
 * file browser's line (#8930) draw the same glyph, heading, tone and Reconnect
 * button from here, so a dropped session reads and recovers the same in both.
 * The file browser and the transfer view's remote pane (#8938) show the whole
 * line as {@link SessionLinkLine}.
 */

/** The terminal's icon for a dropped link. */
const LinkLostIcon = SESSION_END_ICONS.link;

/** The notice's glyph: the dropped link, as the terminal draws it (not Disconnect). */
export function SessionLinkIcon({ testId }: { testId: string }) {
  return <LinkLostIcon size={PANE_NOTICE_ICON_SIZE} data-testid={testId} />;
}

/** "Reconnecting to box…" while it reconnects, else "The connection to box was lost." */
export function sessionLinkHeading(link: Exclude<RemoteLink, "up">, host: string | null): string {
  return link === "reconnecting"
    ? `Reconnecting to ${host ?? "the server"}…`
    : connectionLostReason(host);
}

/**
 * The heading of a session lost for good (#8996): the link came back or ended,
 * but its live session cannot be resumed, so Reconnect would not bring it back.
 */
export function sessionLostHeading(host: string | null): string {
  return `The session on ${host ?? "the server"} can't be resumed.`;
}

/** A running reconnect is a warning; a lost link a failure (#7097). */
export function sessionLinkTone(link: Exclude<RemoteLink, "up">): {
  tone: PaneNoticeTone;
  variant: "reconnecting" | "down";
} {
  return link === "reconnecting"
    ? { tone: "warning", variant: "reconnecting" }
    : { tone: "error", variant: "down" };
}

/** Props for {@link SessionReconnectButton}. */
export interface SessionReconnectButtonProps {
  onClick: () => void;
  /** The tooltip, naming what works again once the session is back. */
  title: string;
  testId: string;
}

/** Reconnect, the terminal's session-end action, as the notice's primary button (#8314). */
export function SessionReconnectButton({ onClick, title, testId }: SessionReconnectButtonProps) {
  return (
    <Button
      variant="primary"
      size="sm"
      icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
      onClick={onClick}
      title={title}
      data-testid={testId}
    >
      Reconnect
    </Button>
  );
}

/** Props for {@link SessionNewShellButton}. */
export interface SessionNewShellButtonProps {
  onClick: () => void;
  /** The tooltip, naming what works again once the new shell runs. */
  title: string;
  testId: string;
}

/**
 * "Start new shell", the terminal's session-lost action (#2512), as the
 * notice's primary button when the session is lost for good (#8996).
 */
export function SessionNewShellButton({ onClick, title, testId }: SessionNewShellButtonProps) {
  return (
    <Button
      variant="primary"
      size="sm"
      icon={<Plus size={ICON_SIZE.sm} />}
      onClick={onClick}
      title={title}
      data-testid={testId}
    >
      {START_NEW_SHELL_LABEL}
    </Button>
  );
}

/**
 * Why a change action is disabled while the session is down or reconnecting
 * (#8930): the heading, then what it waits for. A disabled menu's note and a
 * refused key or drag say it. A session lost for good (#8996) names the new
 * shell, not Reconnect.
 */
export function sessionLinkChangesUnavailable(
  link: Exclude<RemoteLink, "up">,
  host: string | null,
  lost = false
): string {
  if (lost && link !== "reconnecting") {
    return `${sessionLostHeading(host)} Start a new shell to make changes.`;
  }
  const next =
    link === "reconnecting" ? "Changes wait until it is back." : "Reconnect to make changes.";
  return `${sessionLinkHeading(link, host)} ${next}`;
}

/** Props for {@link SessionLinkLine}. */
export interface SessionLinkLineProps {
  /** The session's link; the line shows only while it is not `up`. */
  link: Exclude<RemoteLink, "up">;
  /** The host the session reaches, named in the heading. */
  host: string | null;
  /** Reconnect the session; `null` offers no Reconnect (reconnecting, or lost for good). */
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
 * or reconnecting (#8930, #8938): "Reconnecting to box…" or "The connection to
 * box was lost.", what the list shows meanwhile, and Reconnect. A session lost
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
  return (
    <PaneNotice
      placement="stacked"
      {...sessionLinkTone(link)}
      data-testid={`${testIdPrefix}-link-banner`}
      icon={<SessionLinkIcon testId={`${testIdPrefix}-link-banner-icon`} />}
      heading={lost ? sessionLostHeading(host) : sessionLinkHeading(link, host)}
      subheading={
        link === "reconnecting"
          ? "Changes wait until it is back."
          : lost
            ? "The list shows the last known contents. Start a new shell to browse and make changes."
            : "The list shows the last known contents. Reconnect to browse and make changes."
      }
      announce="polite"
      liveTestId={`${testIdPrefix}-link-banner-live`}
      autoFocusPrimaryAction={false}
      actions={
        newShell ? (
          <SessionNewShellButton
            onClick={newShell}
            title="Start a new shell in the session's tab so you can browse and make changes"
            testId={`${testIdPrefix}-link-new-shell`}
          />
        ) : (
          reconnect && (
            <SessionReconnectButton
              onClick={reconnect}
              title="Reconnect the session so you can browse and make changes"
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

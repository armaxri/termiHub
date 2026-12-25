import { Button, PANE_NOTICE_ICON_SIZE, type PaneNoticeTone } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { SESSION_END_ICONS } from "@/components/Terminal/sessionEndIcons";
import { connectionLostReason, type RemoteLink } from "@/components/FileEditor/remoteEditorSafety";
import { MEANING_ICONS } from "@/utils/meaningIcons";

/**
 * The parts of the notice a surface shows while its remote session is down or
 * reconnecting: the remote file editor's banner (#7097, #8314) and the sidebar
 * file browser's line (#8930) draw the same glyph, heading, tone and Reconnect
 * button from here, so a dropped session reads and recovers the same in both.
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

/**
 * Why a change action is disabled while the session is down or reconnecting
 * (#8930): the heading, then what it waits for. A disabled menu's note and a
 * refused key or drag say it.
 */
export function sessionLinkChangesUnavailable(
  link: Exclude<RemoteLink, "up">,
  host: string | null
): string {
  const next =
    link === "reconnecting" ? "Changes wait until it is back." : "Reconnect to make changes.";
  return `${sessionLinkHeading(link, host)} ${next}`;
}

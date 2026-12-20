import { MonitorDown } from "lucide-react";

import { Button } from "@/components/ui";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { SESSION_END_ICONS } from "@/components/Terminal/sessionEndIcons";

import { connectionLostReason, type RemoteLink } from "./remoteEditorSafety";

/** The terminal's icon for a dropped link: the banner says the same. */
const LinkLostIcon = SESSION_END_ICONS.link;

/** Props for {@link EditorLinkBanner}. */
export interface EditorLinkBannerProps {
  /** The link state of the tab's session. */
  link: RemoteLink;
  /** The host to name, if known. */
  host: string | null;
  /** Whether the buffer has edits that are not on the server. */
  dirty: boolean;
  /** Write the buffer to a file on this computer. */
  onSaveLocalCopy: () => Promise<void> | void;
  /**
   * Reconnect the tab's session (#8314); the button shows while the link is
   * down and this is set.
   */
  onReconnect?: (() => void) | null;
}

/**
 * The banner under the toolbar while a remote editor tab's session is down or
 * reconnecting (#7097). It says the edits are kept, that Save waits for the
 * connection, and offers to keep a copy on this computer, which needs no
 * session. Once the link is down it offers Reconnect (#8314), the terminal's
 * session-end action, so Save works again in place. Renders nothing while the
 * link is up.
 */
export function EditorLinkBanner({
  link,
  host,
  dirty,
  onSaveLocalCopy,
  onReconnect,
}: EditorLinkBannerProps) {
  if (link === "up") return null;
  const cause =
    link === "reconnecting"
      ? `Reconnecting to ${host ?? "the server"}…`
      : connectionLostReason(host);
  const kept = dirty ? " Your changes are kept here." : "";
  const next =
    link === "reconnecting" ? " You can save once it is back." : " Reconnect the session to save.";
  return (
    <div
      className={`file-editor__link-banner file-editor__link-banner--${link === "reconnecting" ? "reconnecting" : "down"}`}
      role="status"
      data-testid="file-editor-link-banner"
    >
      {/* A lost link, as the terminal draws one: not Disconnect. */}
      <LinkLostIcon size={ICON_SIZE.sm} data-testid="file-editor-link-banner-icon" />
      <span className="file-editor__link-banner-text">{`${cause}${kept}${next}`}</span>
      {link !== "reconnecting" && onReconnect && (
        <Button
          variant="primary"
          size="sm"
          icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
          onClick={onReconnect}
          title="Reconnect the session so you can save"
          data-testid="file-editor-link-reconnect"
        >
          Reconnect
        </Button>
      )}
      {dirty && (
        <Button
          variant="secondary"
          size="sm"
          icon={<MonitorDown size={ICON_SIZE.sm} />}
          onClick={() => void onSaveLocalCopy()}
          title="Write your current text to a file on this computer"
          data-testid="file-editor-link-save-local"
        >
          Save a copy on this computer…
        </Button>
      )}
    </div>
  );
}

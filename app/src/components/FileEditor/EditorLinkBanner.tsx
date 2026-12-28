import { MonitorDown } from "lucide-react";

import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  SessionLinkIcon,
  SessionNewShellButton,
  SessionReconnectButton,
  sessionLinkAction,
  sessionLinkHeading,
  sessionLinkTone,
  sessionLostHeading,
} from "@/components/SessionLink/sessionLinkNotice";

import { EditorNotice } from "./EditorNotice";
import { connectionLostReason, type RemoteLink } from "./remoteEditorSafety";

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
  /**
   * Start a new shell in the session's tab; set when the live session is lost
   * for good (#9004), so Reconnect would not bring it back. The banner then
   * says it can't be resumed and offers this in place of Reconnect.
   */
  onStartNewShell?: (() => void) | null;
}

/**
 * The banner under the toolbar while a remote editor tab's session is down or
 * reconnecting (#7097). It says the edits are kept, that Save waits for the
 * connection, and offers to keep a copy on this computer, which needs no
 * session. Once the link is down it offers the terminal's action for the
 * state (#8314, #9601): "Connection failed" with Retry, "Session ended" with
 * Reconnect, so Save works again in place. A session lost for good
 * (#9004) says it can't be resumed and offers "Start new shell" instead, as the
 * file browser does (#8996); the local copy stays on offer either way, so the
 * edits are never stranded. Renders nothing while the link is up. It is the
 * shared pane notice (#8665).
 */
export function EditorLinkBanner({
  link,
  host,
  dirty,
  onSaveLocalCopy,
  onReconnect,
  onStartNewShell,
}: EditorLinkBannerProps) {
  if (link === "up") return null;
  // Lost for good: the new shell is the way back, so it replaces Reconnect.
  const newShell = link !== "reconnecting" ? (onStartNewShell ?? null) : null;
  const down = link !== "reconnecting" ? link : null;
  const reconnect = down && !newShell ? (onReconnect ?? null) : null;
  // A down link names the host under the state heading, as the file browser does.
  const lostReason = down && !newShell ? `${connectionLostReason(host)} ` : "";
  const kept = dirty ? " Your changes are kept here." : "";
  const next =
    down === null
      ? " You can save once it is back."
      : newShell
        ? " Start a new shell to save."
        : reconnect
          ? ` ${sessionLinkAction(down)} to save.`
          : " You can save once it is back.";
  const saveCopy = dirty ? (
    <Button
      variant="secondary"
      size="sm"
      icon={<MonitorDown size={ICON_SIZE.sm} />}
      onClick={() => void onSaveLocalCopy()}
      tooltip="Write your current text to a file on this computer"
      data-testid="file-editor-link-save-local"
    >
      Save a copy on this computer…
    </Button>
  ) : null;
  const { tone, variant } = sessionLinkTone(link);
  return (
    <EditorNotice
      tone={tone}
      variant={variant}
      data-testid="file-editor-link-banner"
      icon={<SessionLinkIcon testId="file-editor-link-banner-icon" />}
      heading={newShell ? sessionLostHeading(host) : sessionLinkHeading(link, host)}
      subheading={`${lostReason}${kept}${next}`.replace(/\s+/g, " ").trim()}
      announce="polite"
      actions={
        newShell || reconnect ? (
          <>
            {newShell ? (
              <SessionNewShellButton
                onClick={newShell}
                tooltip="Start a new shell in the session's tab so you can save"
                testId="file-editor-link-new-shell"
              />
            ) : (
              reconnect &&
              down && (
                <SessionReconnectButton
                  link={down}
                  onClick={reconnect}
                  purpose="save"
                  testId="file-editor-link-reconnect"
                />
              )
            )}
            {saveCopy}
          </>
        ) : (
          saveCopy
        )
      }
    />
  );
}

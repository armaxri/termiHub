import { Upload } from "lucide-react";
import { Spinner } from "@/components/ui";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import type { RemoteDesktopFilesStatus } from "@/hooks/useRemoteDesktopFiles";
import { routeVia, unavailableCopy } from "./fileTransfer";

import { ICON_SIZE } from "@/components/ui/iconSize";
interface RemoteDesktopDropOverlayProps {
  /** The session's file side channel. */
  files: RemoteDesktopFilesStatus;
  /** What the drop holds: one name or "N files". */
  subject: string;
  /** The folder a drop lands in (the session's choice or the default). */
  destDir: string | null;
}

/**
 * The dashed drop target shown while OS files are dragged over a graphical
 * session. Its words sit on a solid card (the popover surface, #8479), so
 * they read on any remote picture, bright or dark. It names the exact
 * destination — folder, the host the bytes land on, and the carrier — before
 * anything moves; without a usable route it explains why and how to enable
 * file transfer, and the drop is ignored.
 */
export function RemoteDesktopDropOverlay({
  files,
  subject,
  destDir,
}: RemoteDesktopDropOverlayProps) {
  if (files.status === "ready") {
    const { channel } = files;
    return (
      <div className="rd-drop" data-testid="remote-desktop-drop-overlay" data-state="ready">
        <div className="rd-drop__card">
          <Upload className="rd-drop__icon" size={ICON_SIZE.xl} aria-hidden />
          <span className="rd-drop__title">Drop to upload {subject}</span>
          <span className="rd-drop__sub">
            to <code>{destDir ?? files.defaultDir}</code> on <code>{channel.host}</code>
          </span>
          <span className="rd-drop__sub" data-testid="remote-desktop-drop-route">
            {routeVia(channel)}
          </span>
          {!channel.sameHost && (
            <span className="rd-drop__sub rd-drop__sub--warn">
              <MEANING_ICONS.warning
                className={MEANING_TONE_CLASS.warning}
                size={ICON_SIZE.sm}
                aria-hidden
              />
              {channel.host} is not the desktop host
            </span>
          )}
        </div>
      </div>
    );
  }

  if (files.status === "resolving") {
    return (
      <div
        className="rd-drop rd-drop--off"
        data-testid="remote-desktop-drop-overlay"
        data-state="resolving"
      >
        <div className="rd-drop__card">
          <Spinner size="md" label={null} />
          <span className="rd-drop__title">Checking the file route…</span>
        </div>
      </div>
    );
  }

  // A linked SSH route waiting for its secret (#4265): the drop asks for it,
  // then uploads.
  if (files.status === "degraded" && files.needsSecret) {
    const secret = files.needsSecret.kind === "key_passphrase" ? "key passphrase" : "password";
    return (
      <div className="rd-drop" data-testid="remote-desktop-drop-overlay" data-state="needsSecret">
        <div className="rd-drop__card">
          <Upload className="rd-drop__icon" size={ICON_SIZE.xl} aria-hidden />
          <span className="rd-drop__title">Drop to upload {subject}</span>
          <span className="rd-drop__sub">
            to <code>{files.channel.host}</code> — you'll be asked for the {secret} of{" "}
            <code>
              {files.needsSecret.username}@{files.needsSecret.host}
            </code>{" "}
            first
          </span>
        </div>
      </div>
    );
  }

  const copy =
    files.status === "unavailable"
      ? unavailableCopy(files.reason)
      : { title: "File transfer isn't available right now", hint: files.message };
  return (
    <div
      className="rd-drop rd-drop--off"
      data-testid="remote-desktop-drop-overlay"
      data-state={files.status === "unavailable" ? files.reason : files.status}
    >
      <div className="rd-drop__card">
        <Upload className="rd-drop__icon" size={ICON_SIZE.xl} aria-hidden />
        <span className="rd-drop__title">{copy.title}</span>
        <span className="rd-drop__sub">{copy.hint}</span>
      </div>
    </div>
  );
}

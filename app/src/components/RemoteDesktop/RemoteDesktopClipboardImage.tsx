import { useCallback, useEffect, useState } from "react";
import { ImageDown, ImageUp } from "lucide-react";
import { toast } from "@/components/ui";
import {
  remoteDesktopClipboardImageStatus,
  remoteDesktopCopyClipboardImage,
  remoteDesktopSendClipboardImage,
} from "@/services/api";
import type { ClipboardImageInfo, ClipboardImageStatus } from "@/types/remoteDesktop";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { RemoteDesktopClipboardActions } from "./RemoteDesktopClipboardActions";
import {
  RemoteDesktopPopoverAction,
  RemoteDesktopPopoverStatus,
  usePopoverStatus,
} from "./RemoteDesktopPopoverAction";

interface RemoteDesktopClipboardImageProps {
  /** The graphical session whose clipboard image this section drives. */
  sessionId: string;
  /** View-only sessions never push local data, so "Send" is hidden. */
  viewOnly: boolean;
}

/** `1920 × 1080` */
function formatDimensions(info: ClipboardImageInfo): string {
  return `${info.width} × ${info.height}`;
}

/**
 * Image section of the remote-desktop clipboard panel.
 *
 * Shows whether the remote copied an image (with its dimensions) and offers
 * "Send image to remote" (local OS clipboard → remote) and "Copy image to this
 * computer" (remote → local OS clipboard), the same verbs and the same order
 * the Text and Files sections use (#8476, #10076). The pixels never enter the webview — the backend moves
 * them and enforces the size caps. Hidden entirely when the session has no
 * image clipboard (a VNC server without Extended Clipboard `dib`).
 * Outcomes show in the section's status line, as in Text and Files (#9887);
 * failures toast.
 */
export function RemoteDesktopClipboardImage({
  sessionId,
  viewOnly,
}: RemoteDesktopClipboardImageProps) {
  const [status, setStatus] = useState<ClipboardImageStatus | null>(null);
  const { status: outcome, show } = usePopoverStatus();

  useEffect(() => {
    let cancelled = false;
    remoteDesktopClipboardImageStatus(sessionId)
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch((err) =>
        frontendLog("remote_desktop", `clipboard_image_info failed: ${errorMessage(err)}`)
      );
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const handleCopy = useCallback(async () => {
    let info: ClipboardImageInfo | null;
    try {
      info = await remoteDesktopCopyClipboardImage(sessionId);
    } catch (err) {
      frontendLog("remote_desktop", `copy_clipboard_image failed: ${errorMessage(err)}`);
      toast.failure({ title: "Couldn't copy the image", reason: err });
      return;
    }
    if (info) show("success", `Image copied to this computer (${formatDimensions(info)})`);
    else show("info", "No remote image to copy");
  }, [sessionId, show]);

  const handleSend = useCallback(async () => {
    let info: ClipboardImageInfo | null;
    try {
      info = await remoteDesktopSendClipboardImage(sessionId);
    } catch (err) {
      // e.g. the local image is over the 32 MiB cap (#4088): the reason says so.
      frontendLog("remote_desktop", `send_clipboard_image failed: ${errorMessage(err)}`);
      toast.failure({ title: "Couldn't send the image", reason: err });
      return;
    }
    if (info) show("success", `Image sent to remote (${formatDimensions(info)})`);
    else show("info", "No image on this computer's clipboard");
  }, [sessionId, show]);

  if (!status?.supported) return null;

  return (
    <section
      className="rd-clipboard__section"
      aria-label="Image"
      data-testid="remote-desktop-clipboard-image"
    >
      <h3 className="rd-clipboard__heading">Image</h3>
      <span className="rd-clipboard__image-meta" data-testid="remote-desktop-clipboard-image-meta">
        {status.image
          ? `Remote image · ${formatDimensions(status.image)}`
          : "The remote has not copied an image"}
      </span>
      <RemoteDesktopClipboardActions
        send={
          !viewOnly && (
            <RemoteDesktopPopoverAction
              icon={ImageUp}
              label="Send image to remote"
              onClick={handleSend}
              pendingLabel="Sending…"
              data-testid="remote-desktop-clipboard-send-image"
            />
          )
        }
        copy={
          status.image && (
            <RemoteDesktopPopoverAction
              icon={ImageDown}
              label="Copy image to this computer"
              onClick={handleCopy}
              pendingLabel="Copying…"
              data-testid="remote-desktop-clipboard-copy-image"
            />
          )
        }
      />
      <RemoteDesktopPopoverStatus status={outcome} testId="remote-desktop-clipboard-image-status" />
    </section>
  );
}

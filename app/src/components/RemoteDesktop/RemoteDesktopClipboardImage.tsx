import { useCallback, useEffect, useState } from "react";
import { ImageDown, ImageUp } from "lucide-react";
import { Button, toast } from "@/components/ui";
import {
  remoteDesktopClipboardImageStatus,
  remoteDesktopCopyClipboardImage,
  remoteDesktopSendClipboardImage,
} from "@/services/api";
import type { ClipboardImageInfo, ClipboardImageStatus } from "@/types/remoteDesktop";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";

import { ICON_SIZE } from "@/components/ui/iconSize";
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
 * "Copy image to this computer" (remote → local OS clipboard) and "Send image
 * to remote" (local OS clipboard → remote), the same verbs the Text and Files
 * sections use (#8476). The pixels never enter the webview — the backend moves
 * them and enforces the size caps. Hidden entirely when the session has no
 * image clipboard (a VNC server without Extended Clipboard `dib`).
 */
export function RemoteDesktopClipboardImage({
  sessionId,
  viewOnly,
}: RemoteDesktopClipboardImageProps) {
  const [status, setStatus] = useState<ClipboardImageStatus | null>(null);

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
    if (info) {
      // toast-policy: no-in-place-surface — the image is on the local clipboard
      toast.success(`Image copied to this computer (${formatDimensions(info)})`);
    } else {
      // toast-policy: explains-outcome — nothing was copied, and this says why
      toast.info("No remote image to copy");
    }
  }, [sessionId]);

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
    if (info) {
      // toast-policy: no-in-place-surface — the image is on the remote clipboard
      toast.success(`Image sent to remote (${formatDimensions(info)})`);
    } else {
      // toast-policy: explains-outcome — nothing was sent, and this says why
      toast.info("No image on this computer's clipboard");
    }
  }, [sessionId]);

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
      <div className="rd-clipboard__actions">
        {status.image && (
          <Button
            variant="secondary"
            size="sm"
            icon={<ImageDown size={ICON_SIZE.sm} />}
            onClick={handleCopy}
            pendingLabel="Copying…"
            data-testid="remote-desktop-clipboard-copy-image"
          >
            Copy image to this computer
          </Button>
        )}
        {!viewOnly && (
          <Button
            variant="secondary"
            size="sm"
            icon={<ImageUp size={ICON_SIZE.sm} />}
            onClick={handleSend}
            pendingLabel="Sending…"
            data-testid="remote-desktop-clipboard-send-image"
          >
            Send image to remote
          </Button>
        )}
      </div>
    </section>
  );
}

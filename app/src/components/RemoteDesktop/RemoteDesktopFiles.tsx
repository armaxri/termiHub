import { useEffect, useRef, useState, type RefObject } from "react";
import { Download, FolderOpen, ShieldCheck, Upload, X } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Button, Spinner } from "@/components/ui";
import { TransferEntryRow, useTransferSiblingNames } from "@/components/TransferQueue";
import { useAppStore } from "@/store/appStore";
import { useProjectedTransfers } from "@/store/useProjectedTransfers";
import { useTransferControls } from "@/hooks/useTransferControls";
import type { RemoteDesktopFilesStatus } from "@/hooks/useRemoteDesktopFiles";
import { routeCarrier, unavailableCopy } from "./fileTransfer";
import { RemoteDesktopUploadFolderDialog } from "./RemoteDesktopUploadFolderDialog";
import { listRemoteFolders } from "./browseRemoteFiles";

import { ICON_SIZE } from "@/components/ui/iconSize";
interface RemoteDesktopFilesProps {
  /** The graphical session (its transfers are listed). */
  sessionId: string;
  /** The session's file side channel. */
  files: RemoteDesktopFilesStatus;
  /** The folder uploads go to (the session's choice or the default). */
  destDir: string | null;
  /** Pick local files and upload them (into `dest` when given). */
  onUpload: (dest?: string) => Promise<void>;
  /** Open the File Browser on the side channel at the upload folder (#4193). */
  onBrowse: () => void;
  /** Re-resolve a degraded route. */
  onRetry: () => void;
  onClose: () => void;
  /** Where focus returns when the popover closes: the toolbar's Files button (#6593). */
  returnFocusRef?: RefObject<HTMLElement | null>;
}

/**
 * Move focus into the popover when it opens and back to its opener when it
 * closes (#6593), so Escape or the X never drops focus on the page body.
 * Focus only returns when it was lost or still inside the popover: Browse
 * remote files hands focus to the File Browser, which keeps it.
 */
function usePopoverFocus(
  containerRef: RefObject<HTMLDivElement | null>,
  returnFocusRef: RefObject<HTMLElement | null> | undefined
): void {
  useEffect(() => {
    const container = containerRef.current;
    const opener = document.activeElement;
    // The Files button, else whatever opened the popover (a mouse click in
    // WKWebView leaves the button unfocused, so the ref comes first).
    const returnTo =
      returnFocusRef?.current ??
      (opener instanceof HTMLElement && opener !== document.body ? opener : null);
    container?.focus();
    return () => {
      const active = document.activeElement;
      const lost = !active || active === document.body || !!container?.contains(active);
      if (!lost) return;
      if (returnTo?.isConnected) returnTo.focus();
    };
  }, [containerRef, returnFocusRef]);
}

/** The route line or the reason there is none, per channel state. */
function RouteStatus({
  files,
  destDir,
  onRetry,
}: Pick<RemoteDesktopFilesProps, "files" | "destDir" | "onRetry">) {
  if (files.status === "resolving") {
    return (
      <div className="rd-files__route" data-testid="remote-desktop-files-route">
        <Spinner size="sm" label={null} />
        <span>Checking the file route…</span>
      </div>
    );
  }
  if (files.status === "ready") {
    const { channel } = files;
    return (
      <div className="rd-files__route" data-testid="remote-desktop-files-route">
        <ShieldCheck size={ICON_SIZE.sm} aria-hidden />
        <span>
          <code>{destDir ?? files.defaultDir}</code> on <code>{channel.host}</code> ·{" "}
          {routeCarrier(channel)}
          {!channel.sameHost && ` — ${channel.host} is not the desktop host`}
        </span>
      </div>
    );
  }
  if (files.status === "unavailable") {
    const copy = unavailableCopy(files.reason);
    return (
      <div className="rd-files__route" data-testid="remote-desktop-files-route">
        <span>
          <strong>{copy.title}.</strong> {copy.hint}
        </span>
      </div>
    );
  }
  return (
    <div className="rd-files__route rd-files__route--warn" data-testid="remote-desktop-files-route">
      <MEANING_ICONS.warning
        className={MEANING_TONE_CLASS.warning}
        size={ICON_SIZE.sm}
        aria-hidden
      />
      <span>{files.message}</span>
      <Button
        variant="ghost"
        size="xs"
        icon={<MEANING_ICONS.retry size={ICON_SIZE.xs} />}
        onClick={onRetry}
        data-testid="remote-desktop-files-retry"
      >
        Retry
      </Button>
    </div>
  );
}

/**
 * The toolbar's Files popover:
 * the route line (folder · file host · carrier — the trust statement),
 * **Upload files…**, **Upload to folder…**, **Browse remote files** (the File
 * Browser on the same side channel, #4193) and this session's transfers,
 * mirrored from the Transfers queue with the same rows and controls.
 */
export function RemoteDesktopFiles({
  sessionId,
  files,
  destDir,
  onUpload,
  onBrowse,
  onRetry,
  onClose,
  returnFocusRef,
}: RemoteDesktopFilesProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  usePopoverFocus(containerRef, returnFocusRef);
  const [folderOpen, setFolderOpen] = useState(false);
  const { queue } = useProjectedTransfers();
  const { handlePause, handleResume, handleCancel, handleRetry } = useTransferControls();
  const removeTransfer = useAppStore((s) => s.removeTransfer);
  const transfers = Object.values(queue).filter((t) => t.sessionId === sessionId);
  const transferNames = useTransferSiblingNames(transfers);
  const ready = files.status === "ready";

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape closes the dialog from anywhere inside it; the lint allows this on <dialog> but cannot see role="dialog"
    <div
      ref={containerRef}
      className="rd-files"
      role="dialog"
      tabIndex={-1}
      aria-label="Files"
      data-testid="remote-desktop-files"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div className="rd-files__header">
        <span>Files</span>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={<X size={ICON_SIZE.sm} />}
          title="Close"
          onClick={onClose}
          data-testid="remote-desktop-files-close"
        />
      </div>
      <RouteStatus files={files} destDir={destDir} onRetry={onRetry} />
      <div className="rd-files__actions">
        <Button
          variant="ghost"
          size="sm"
          fullWidth
          icon={<Upload size={ICON_SIZE.sm} />}
          disabled={!ready}
          onClick={() => onUpload()}
          pendingLabel="Uploading…"
          data-testid="remote-desktop-files-upload"
        >
          <span className="rd-files__label">Upload files…</span>
          <span className="rd-files__hint">or drop on screen</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          fullWidth
          icon={<FolderOpen size={ICON_SIZE.sm} />}
          disabled={!ready}
          onClick={() => setFolderOpen(true)}
          data-testid="remote-desktop-files-upload-folder"
        >
          <span className="rd-files__label">Upload to folder…</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          fullWidth
          icon={<Download size={ICON_SIZE.sm} />}
          disabled={!ready}
          onClick={onBrowse}
          data-testid="remote-desktop-files-browse"
        >
          <span className="rd-files__label">Browse remote files</span>
          <span className="rd-files__hint">download</span>
        </Button>
      </div>
      {transfers.length > 0 && (
        <div
          className="rd-files__transfers transfer-grid transfer-grid--compact"
          data-testid="remote-desktop-files-transfers"
        >
          {transfers.map((t) => (
            <TransferEntryRow
              key={t.id}
              entry={t}
              compact
              siblingNames={transferNames}
              onPause={handlePause}
              onResume={handleResume}
              onCancel={handleCancel}
              onRetry={handleRetry}
              onRemove={removeTransfer}
            />
          ))}
        </div>
      )}
      {ready && (
        <RemoteDesktopUploadFolderDialog
          open={folderOpen}
          host={files.channel.host}
          defaultDir={destDir ?? files.defaultDir}
          listFolders={(dir) => listRemoteFolders(sessionId, dir)}
          onCancel={() => setFolderOpen(false)}
          onSubmit={(dir) => {
            setFolderOpen(false);
            void onUpload(dir);
          }}
        />
      )}
    </div>
  );
}

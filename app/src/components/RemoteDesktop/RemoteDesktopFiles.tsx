import { useMemo, useState, type RefObject } from "react";
import { FolderInput, FolderOpen, ShieldCheck, Upload } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Button, Spinner } from "@/components/ui";
import { t } from "@/i18n/catalog";
import {
  TransferRows,
  transferListRows,
  useDiscardPartialConfirm,
  useTransferHosts,
} from "@/components/TransferQueue";
import { useProjectedTransfers } from "@/store/useProjectedTransfers";
import { isTerminalTransferState, type TransferEntry } from "@/types/transfer";
import type { RemoteDesktopFilesStatus } from "@/hooks/useRemoteDesktopFiles";
import { routeCarrier, unavailableCopy } from "./fileTransfer";
import { RemoteDesktopUploadFolderDialog } from "./RemoteDesktopUploadFolderDialog";
import { listRemoteFolders } from "./browseRemoteFiles";
import { RemoteDesktopPopover } from "./RemoteDesktopPopover";
import {
  RemoteDesktopPopoverAction,
  RemoteDesktopPopoverActions,
} from "./RemoteDesktopPopoverAction";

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

/** The rows of `queue` that belong to the session `sessionId`. */
function sessionTransfers(
  queue: Record<string, TransferEntry>,
  sessionId: string
): Record<string, TransferEntry> {
  return Object.fromEntries(Object.entries(queue).filter(([, t]) => t.sessionId === sessionId));
}

/**
 * Why the Files actions are off, or `null` while the route is ready (#9292):
 * the off-with-reason contract (#9023), so the buttons stay in the tab order
 * and say why on hover and keyboard focus, in the route line's own words.
 */
export function filesActionsOffReason(files: RemoteDesktopFilesStatus): string | null {
  switch (files.status) {
    case "ready":
      return null;
    case "resolving":
      return "Checking the file route…";
    case "unavailable":
      return unavailableCopy(files.reason).hint;
    default:
      return files.message;
  }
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
          {/* Uploads never overwrite: a clash gets a numbered name ("notes (1).md").
              Stated here because the file browser asks instead (#8479). */}
          <span className="rd-files__clash" data-testid="remote-desktop-files-clash-note">
            Name clashes keep both files.
          </span>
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
 * **Upload files…**, **Upload to folder…**, **Browse remote files…** (the File
 * Browser on the same side channel, #4193; off with the route's reason while
 * it is not ready, #9292) and this session's transfers:
 * the Transfers panel's own list in its compact form (#9287), so a dropped
 * folder is one folder row and a failed row comes first, with **Clear
 * finished** for this session's rows.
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
  const [folderOpen, setFolderOpen] = useState(false);
  const { queue } = useProjectedTransfers();
  const sessionQueue = useMemo(() => sessionTransfers(queue, sessionId), [queue, sessionId]);
  const transfers = useMemo(() => Object.values(sessionQueue), [sessionQueue]);
  const rows = useMemo(() => transferListRows(transfers), [transfers]);
  const { hostOf } = useTransferHosts(transfers);
  // Remove and Clear finished ask before discarding a large partial (#9200);
  // Clear finished leaves other sessions' rows alone (#9287).
  const {
    requestRemove,
    requestRemoveAll,
    requestClearFinished,
    dialog: discardDialog,
  } = useDiscardPartialConfirm(sessionQueue, { scoped: true });
  const hasFinished = transfers.some((t) => isTerminalTransferState(t.state));
  const ready = files.status === "ready";
  const offReason = filesActionsOffReason(files);

  return (
    <RemoteDesktopPopover
      title="Files"
      className="rd-files"
      testId="remote-desktop-files"
      closeTestId="remote-desktop-files-close"
      onClose={onClose}
      returnFocusRef={returnFocusRef}
    >
      <RouteStatus files={files} destDir={destDir} onRetry={onRetry} />
      {/* The Clipboard popover's action look (#9769): a ready action reads as
          enabled. Each glyph means its deed: Upload to folder is the arrow into a
          folder, not the toolbar Files button's open folder; Browse is the File
          browser's own glyph, never the download arrow. */}
      <RemoteDesktopPopoverActions>
        <RemoteDesktopPopoverAction
          icon={Upload}
          label="Upload files…"
          hint="or drop on screen"
          disabledReason={offReason}
          onClick={() => onUpload()}
          pendingLabel="Uploading…"
          data-testid="remote-desktop-files-upload"
        />
        <RemoteDesktopPopoverAction
          icon={FolderInput}
          label="Upload to folder…"
          disabledReason={offReason}
          onClick={() => setFolderOpen(true)}
          data-testid="remote-desktop-files-upload-folder"
        />
        <RemoteDesktopPopoverAction
          icon={FolderOpen}
          label="Browse remote files…"
          hint="in the File browser"
          disabledReason={offReason}
          onClick={onBrowse}
          data-testid="remote-desktop-files-browse"
        />
      </RemoteDesktopPopoverActions>
      {rows.length > 0 && (
        <>
          <TransferRows
            rows={rows}
            compact
            hostOf={hostOf}
            onRemove={requestRemove}
            onRemoveAll={requestRemoveAll}
            className="rd-files__transfers transfer-grid transfer-grid--compact"
            testId="remote-desktop-files-transfers"
          />
          <div className="rd-files__transfers-footer">
            {/* Off with a reason, as in the Transfers panel (#9404): focus stays. */}
            <Button
              variant="secondary"
              size="xs"
              tooltip="Remove this session's transfers that are no longer running"
              disabledReason={hasFinished ? null : t("transfer.clearFinished.none")}
              data-testid="remote-desktop-files-clear-finished"
              onClick={requestClearFinished}
            >
              Clear finished
            </Button>
          </div>
        </>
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
      {discardDialog}
    </RemoteDesktopPopover>
  );
}

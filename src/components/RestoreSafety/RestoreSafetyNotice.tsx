import { useState } from "react";
import { History } from "lucide-react";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { RestoreSafetyNotice as Notice } from "@/types/backup";
import "./RestoreSafetyNotice.css";

export interface RestoreSafetyNoticeProps {
  notice: Notice;
  /** An inline error from the last action. */
  error?: string;
  onUndo: () => Promise<void>;
  onShowFile: () => Promise<void>;
  onDelete: () => Promise<void>;
  onClose: () => Promise<void>;
}

/** "Macros and Settings", "Macros, Settings and Plugins". */
export function partsText(labels: string[]): string {
  const lower = labels.map((l) => l.toLowerCase());
  if (lower.length <= 1) return lower[0] ?? "data";
  return `${lower.slice(0, -1).join(", ")} and ${lower[lower.length - 1]}`;
}

/** The notice's sentence for a restore that can be undone, or an undo that is done. */
export function noticeText(notice: Notice): string {
  const { record } = notice;
  const parts = partsText(record.sections);
  if (notice.kind === "undone") {
    return `The restore of ${record.source} was undone. Your previous ${parts} are back.`;
  }
  return `Restored ${parts} from ${record.source}. Your previous setup was saved, so you can undo this restore.`;
}

/** What Undo restore does, shown before it runs. */
export function undoConfirmText(notice: Notice): string {
  const parts = partsText(notice.record.sections);
  const credentials = notice.record.credentials ? ", credentials included," : "";
  return `Undo restore puts your previous ${parts}${credentials} back and restarts termiHub. Save any open work first.`;
}

/**
 * One-time notice after a restore that can be undone, or after an undo (#6811).
 */
export function RestoreSafetyNotice({
  notice,
  error,
  onUndo,
  onShowFile,
  onDelete,
  onClose,
}: RestoreSafetyNoticeProps) {
  const [confirming, setConfirming] = useState(false);
  const restored = notice.kind === "restored";

  return (
    <div className="restore-safety" role="status" data-testid="restore-safety-notice">
      <div className="restore-safety__header">
        <History size={ICON_SIZE.sm} aria-hidden />
        <span className="restore-safety__title">
          {restored ? "Backup restored" : "Restore undone"}
        </span>
      </div>
      <p className="restore-safety__message" data-testid="restore-safety-message">
        {confirming ? undoConfirmText(notice) : noticeText(notice)}
      </p>
      {error && (
        <p className="restore-safety__error" role="alert" data-testid="restore-safety-error">
          {error}
        </p>
      )}
      <div className="restore-safety__actions">
        {restored && confirming && (
          <>
            <Button variant="secondary" size="sm" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={onUndo}
              errorToast={false}
              pendingLabel="Undoing…"
              data-testid="restore-safety-undo-confirm"
            >
              Undo and restart
            </Button>
          </>
        )}
        {restored && !confirming && (
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={onDelete}
              errorToast={false}
              data-testid="restore-safety-delete"
            >
              Delete copy
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={onShowFile}
              errorToast={false}
              data-testid="restore-safety-show-file"
            >
              Show file
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={onClose}
              data-testid="restore-safety-keep"
            >
              Keep
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setConfirming(true)}
              data-testid="restore-safety-undo"
            >
              Undo restore
            </Button>
          </>
        )}
        {!restored && (
          <Button
            variant="secondary"
            size="sm"
            onClick={onClose}
            data-testid="restore-safety-close"
          >
            Close
          </Button>
        )}
      </div>
    </div>
  );
}

import { useState } from "react";
import { History } from "lucide-react";
import { Button, ConfirmDialog } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { RestoreSafetyNotice as Notice } from "@/types/backup";
import { formatCalendarDate } from "@/utils/formatters";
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
  return `Restored ${parts} from ${record.source}. A ${SAFETY_COPY} was saved, so you can undo this restore. ${undoLaterText(notice)}`;
}

/** Where the kept safety copy can still undo the restore, and until when (#7895). */
export function undoLaterText(notice: Notice): string {
  const until = formatCalendarDate(notice.expiresAt);
  const place = `You can also undo it later under ${BACKUP_SETTINGS_PATH}`;
  return until ? `${place} until ${until}.` : `${place}.`;
}

/** The settings page that keeps offering the undo (#7895). */
export const BACKUP_SETTINGS_PATH = "Settings ▸ Backup & restore";

/** The one name for the file a restore saves first (#6887). */
export const SAFETY_COPY = "safety copy of your previous setup";

/** What Keep safety copy does: close the notice, keep the file for a while. */
export const KEEP_HINT =
  "Keep safety copy closes this notice and keeps the safety copy until the next restore or for 30 days.";

/** The consequence of deleting the safety copy, shown before it runs. */
export const DELETE_CONFIRM_TEXT = `This deletes the ${SAFETY_COPY}. You can no longer undo this restore.`;

/** What Undo restore does, shown before it runs. */
export function undoConfirmText(notice: Notice): string {
  const parts = partsText(notice.record.sections);
  const credentials = notice.record.credentials ? ", credentials included," : "";
  return `Undo restore puts your previous ${parts}${credentials} back and restarts termiHub. Save any open work first.`;
}

/**
 * One-time notice after a restore that can be undone, or after an undo (#6811).
 *
 * A named region, so F6 reaches its actions (#7172); the sentence alone is a
 * polite `status`, so a change (the undo confirmation) is spoken without the
 * buttons being read out as part of it.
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
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const restored = notice.kind === "restored";

  return (
    <div
      className="restore-safety"
      role="region"
      aria-labelledby="restore-safety-title"
      data-testid="restore-safety-notice"
    >
      <div className="restore-safety__header">
        <History size={ICON_SIZE.sm} aria-hidden />
        <span id="restore-safety-title" className="restore-safety__title">
          {restored ? "Backup restored" : "Restore undone"}
        </span>
      </div>
      <p className="restore-safety__message" role="status" data-testid="restore-safety-message">
        {confirming ? undoConfirmText(notice) : noticeText(notice)}
      </p>
      {restored && !confirming && (
        <p className="restore-safety__hint" data-testid="restore-safety-keep-hint">
          {KEEP_HINT}
        </p>
      )}
      {restored && !confirming && (
        // Looking at the file is a side step, not a choice: a link (undo-1, #7524).
        <div className="restore-safety__link-row">
          <Button
            variant="link"
            size="sm"
            onClick={onShowFile}
            errorToast={false}
            data-testid="restore-safety-show-file"
          >
            Show safety copy
          </Button>
        </div>
      )}
      {error && (
        <p className="restore-safety__error" role="alert" data-testid="restore-safety-error">
          {error}
        </p>
      )}
      {/* One footer per state, each with at most one primary action. */}
      {restored && confirming && (
        <div className="restore-safety__actions">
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
        </div>
      )}
      {/* Undo is what the notice is for: the one primary action (undo-1, #7524). */}
      {restored && !confirming && (
        <div className="restore-safety__actions">
          <Button variant="secondary" size="sm" onClick={onClose} data-testid="restore-safety-keep">
            Keep safety copy
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => setConfirming(true)}
            data-testid="restore-safety-undo"
          >
            Undo restore
          </Button>
        </div>
      )}
      {!restored && (
        <div className="restore-safety__actions">
          <Button
            variant="secondary"
            size="sm"
            onClick={onClose}
            data-testid="restore-safety-close"
          >
            Close
          </Button>
        </div>
      )}
      {restored && !confirming && (
        // Destructive, so apart from the everyday choices on a row of its own.
        <div className="restore-safety__danger-row">
          <Button
            variant="danger"
            size="sm"
            onClick={() => setConfirmingDelete(true)}
            data-testid="restore-safety-delete"
          >
            Delete safety copy…
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={restored && confirmingDelete}
        title="Delete the safety copy?"
        variant="danger"
        message={DELETE_CONFIRM_TEXT}
        confirmLabel="Delete safety copy"
        confirmVariant="danger"
        confirmErrorToast={false}
        confirmOnEnter={false}
        testIdBase="restore-safety-delete"
        data-testid="restore-safety-delete-dialog"
        onConfirm={async () => {
          await onDelete();
          setConfirmingDelete(false);
        }}
        onCancel={() => setConfirmingDelete(false)}
      />
    </div>
  );
}

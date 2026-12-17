import { useState } from "react";
import { History } from "lucide-react";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { RestoreSafetyNotice as Notice } from "@/types/backup";
import { formatCalendarDate } from "@/utils/formatters";
import "./RestoreSafetyNotice.css";

export interface RestoreSafetyNoticeProps {
  notice: Notice;
  /** An inline error from the last action. */
  error?: string;
  onUndo: () => Promise<void>;
  /** Keep (restored) or Close (undone): dismiss the notice; the safety copy stays. */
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
  return `Restored ${parts} from ${record.source}. ${undoUntilText(notice)}`;
}

/**
 * Until when the restore can be undone (#8043). Past the notice, the undo,
 * showing and deleting the safety copy stay on Settings ▸ Backup & restore
 * (`KeptSafetyCopy`, #7895) until the copy expires.
 */
export function undoUntilText(notice: Notice): string {
  const until = formatCalendarDate(notice.expiresAt);
  return until ? `You can undo this until ${until}.` : "You can undo this.";
}

/** The one name for the file a restore saves first (#6887). */
export const SAFETY_COPY = "safety copy of your previous setup";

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
 * The restore result in one sentence, with Keep and Undo restore (#8043);
 * showing or deleting the safety copy lives on Settings ▸ Backup & restore.
 *
 * A named region, so F6 reaches its actions (#7172); the sentence alone is a
 * polite `status`, so a change (the undo confirmation) is spoken without the
 * buttons being read out as part of it.
 */
export function RestoreSafetyNotice({ notice, error, onUndo, onClose }: RestoreSafetyNoticeProps) {
  const [confirmingUndo, setConfirmingUndo] = useState(false);
  const restored = notice.kind === "restored";
  // An undo that needed no restart turns the notice into "Restore undone".
  const confirming = restored && confirmingUndo;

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
      {error && (
        <p className="restore-safety__error" role="alert" data-testid="restore-safety-error">
          {error}
        </p>
      )}
      {/* One footer per state, each with at most one primary action. */}
      {confirming && (
        <div className="restore-safety__actions">
          <Button variant="secondary" size="sm" onClick={() => setConfirmingUndo(false)}>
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
            Keep
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => setConfirmingUndo(true)}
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
    </div>
  );
}

import { memo } from "react";
import { Pause, Play, ListX, FolderOpen } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Button, Tooltip } from "@/components/ui";
import type { TransferQueueState } from "@/types/transfer";
import { t } from "@/i18n/catalog";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Props for {@link TransferControls}. */
export interface TransferControlsProps {
  /** Current lifecycle state, driving which controls are shown. */
  state: TransferQueueState;
  /** Pause an active transfer. */
  onPause: () => void | Promise<void>;
  /** Resume a paused transfer. */
  onResume: () => void | Promise<void>;
  /** Cancel a queued/active/paused transfer. */
  onCancel: () => void | Promise<void>;
  /** Retry a failed/cancelled transfer. */
  onRetry: () => void | Promise<void>;
  /** Remove a terminal row from the queue (local only). */
  onRemove: () => void;
  /**
   * Show a finished download in the OS file manager (#5834). Rendered only for a
   * `completed` row, and only when given (a download whose destination is known).
   */
  onReveal?: () => void;
  /** Platform wording for {@link onReveal} ("Reveal in Finder", …). */
  revealLabel?: string;
  /**
   * Id of the row's failure reason (#6522): Retry is described by it, so a
   * screen reader says why the transfer failed together with "Retry transfer".
   */
  retryDescribedBy?: string;
  /**
   * Why Retry cannot help a failed row, or `null` (#8961, the rule of #6522):
   * the row's "Retry won't help" hint. Retry then stays in its place but is
   * unavailable (`aria-disabled`) with this reason as its tooltip, so Retry and
   * Remove sit in the same spots on every failed row. It is not `disabled`, so
   * it stays focusable and its tooltip shows on keyboard focus too.
   */
  retryUnavailableReason?: string | null;
  /**
   * The transfer writes its remote file in place (#7299): the server cannot
   * replace it in one step, so Cancel warns that the file may be left partial.
   */
  inPlace?: boolean;
}

const ICON = ICON_SIZE.sm;

/**
 * State-appropriate action buttons for one Transfer Queue row (#1337).
 *
 * - `active`    → Pause, Cancel
 * - `paused`    → Resume, Cancel
 * - `queued`    → Cancel
 * - `completed` → Reveal in Finder (a download with a known destination), Remove
 * - `failed` / `cancelled` → Retry, Remove — always in that order (#8961); a
 *   failed row whose Retry cannot help shows Retry unavailable, with the reason
 *   as its tooltip, rather than moving it
 *
 * Cancel draws the stop square (`MEANING_ICONS.stop`, #8316): cancelling a
 * transfer stops it, and the `X` means Close or Dismiss elsewhere.
 *
 * Remove only drops the row from the list, so it is a "list ×" icon labelled
 * "Remove from list" — never a trash can, which reads as deleting the file
 * (#5625).
 *
 * Every Transfer Queue row is a queued transfer on the backend's transfer queue
 * — SFTP, remote-to-remote SFTP, FTP, Docker and
 * large local / WSL copies (#3567) — and all of them honour pause / resume /
 * retry, so these controls
 * render for every row (#3304). Byte-based remote-agent transfers never create
 * a row.
 *
 * Each button composes the shared {@link Button} primitive (ghost, icon-only);
 * async control handlers drive the primitive's pending → error/success
 * lifecycle so every action gives feedback.
 *
 * Memoised (#6587): a row binds its handlers to the transfer id, so a progress
 * sample, which changes neither the state nor the handlers, skips the buttons
 * and their tooltips.
 */
export const TransferControls = memo(function TransferControls({
  state,
  onPause,
  onResume,
  onCancel,
  onRetry,
  onRemove,
  onReveal,
  revealLabel = "Show in folder",
  retryDescribedBy,
  retryUnavailableReason = null,
  inPlace = false,
}: TransferControlsProps) {
  const canRetry = state === "failed" || state === "cancelled";
  const retryUnavailable = state === "failed" && !!retryUnavailableReason;
  return (
    <span className="transfer-row__actions">
      {state === "active" && (
        <Tooltip content="Pause" side="top">
          <Button
            iconOnly
            variant="ghost"
            size="sm"
            aria-label="Pause transfer"
            data-testid="transfer-pause"
            icon={<Pause size={ICON} />}
            onClick={onPause}
          />
        </Tooltip>
      )}

      {state === "paused" && (
        <Tooltip content="Resume" side="top">
          <Button
            iconOnly
            variant="ghost"
            size="sm"
            aria-label="Resume transfer"
            data-testid="transfer-resume"
            icon={<Play size={ICON} />}
            onClick={onResume}
          />
        </Tooltip>
      )}

      {canRetry && (
        <Tooltip content={retryUnavailable ? retryUnavailableReason : "Retry"} side="top">
          <Button
            iconOnly
            variant="ghost"
            size="sm"
            aria-label="Retry transfer"
            // Unavailable but still focusable and hoverable, so its tooltip can
            // say why; the row's reason and hint describe it (#8961).
            aria-describedby={retryDescribedBy}
            aria-disabled={retryUnavailable || undefined}
            data-testid="transfer-retry"
            icon={<MEANING_ICONS.retry size={ICON} />}
            onClick={retryUnavailable ? undefined : onRetry}
          />
        </Tooltip>
      )}

      {(state === "active" || state === "paused" || state === "queued") && (
        <Tooltip content={inPlace ? t("transfer.cancel.inPlace.tooltip") : "Cancel"} side="top">
          <Button
            iconOnly
            variant="ghost"
            size="sm"
            aria-label={inPlace ? t("transfer.cancel.inPlace.label") : "Cancel transfer"}
            data-testid="transfer-cancel"
            icon={<MEANING_ICONS.stop size={ICON} />}
            onClick={onCancel}
          />
        </Tooltip>
      )}

      {state === "completed" && onReveal && (
        <Tooltip content={revealLabel} side="top">
          <Button
            iconOnly
            variant="ghost"
            size="sm"
            aria-label={revealLabel}
            data-testid="transfer-reveal"
            icon={<FolderOpen size={ICON} />}
            onClick={onReveal}
          />
        </Tooltip>
      )}

      {(state === "completed" || state === "failed" || state === "cancelled") && (
        <Tooltip content="Remove from list" side="top">
          <Button
            iconOnly
            variant="ghost"
            size="sm"
            aria-label="Remove from list"
            data-testid="transfer-remove"
            icon={<ListX size={ICON} />}
            onClick={onRemove}
          />
        </Tooltip>
      )}
    </span>
  );
});

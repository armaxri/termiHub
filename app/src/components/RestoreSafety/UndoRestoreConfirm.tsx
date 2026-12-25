import { useCallback } from "react";
import { ConfirmDialog } from "@/components/ui";
import { restartAfterBackupRestore, undoBackupRestore } from "@/services/api";
import type { RestoreSafetyNotice as Notice } from "@/types/backup";
import { undoConfirmText } from "./restoreSafetyText";
import { confirmAppRestart } from "@/utils/appRestartGuard";

/** The one title of the undo-restore question, wherever it is asked. */
export const UNDO_RESTORE_TITLE = "Undo restore?";
/** The one confirm label: the undo is followed by the restart. */
export const UNDO_RESTORE_CONFIRM = "Undo and restart";

/**
 * Asks every window whether termiHub may restart (#8569), then runs the
 * sealed, all-or-nothing undo of the last restore and restarts termiHub when
 * the undo needs it; otherwise `afterUndoInPlace` refreshes the caller. A
 * cancel in the close decision undoes nothing. Throws what the undo or the
 * restart throws, for the caller to show.
 */
export async function undoRestoreAndRestart(afterUndoInPlace: () => Promise<void>): Promise<void> {
  // The undo is followed by a restart: ask every window first, as a quit does
  // (#8569). Cancel undoes nothing and keeps everything open.
  if (!(await confirmAppRestart("undoRestoreAndRestart"))) return;
  const result = await undoBackupRestore();
  if (result.restartRequired) {
    await restartAfterBackupRestore();
  } else {
    await afterUndoInPlace();
  }
}

export interface UndoRestoreConfirmProps {
  open: boolean;
  /** The restore that would be undone. */
  notice: Notice;
  /** Runs the undo (normally via {@link undoRestoreAndRestart}) and reports its own failure. */
  onUndo: () => Promise<void>;
  /** Closes the question: on Cancel, and once the undo has run. */
  onClose: () => void;
}

/**
 * The one "Undo restore?" question (#8049), asked the same way by the restore
 * notice and by Settings ▸ Backup & restore: the same words, Cancel and a
 * primary "Undo and restart". Enter does not confirm: the undo restarts
 * termiHub, so it takes a deliberate click.
 */
export function UndoRestoreConfirm({ open, notice, onUndo, onClose }: UndoRestoreConfirmProps) {
  const handleConfirm = useCallback(async () => {
    try {
      await onUndo();
    } finally {
      onClose();
    }
  }, [onUndo, onClose]);

  return (
    <ConfirmDialog
      open={open}
      title={UNDO_RESTORE_TITLE}
      message={undoConfirmText(notice)}
      confirmLabel={UNDO_RESTORE_CONFIRM}
      confirmVariant="primary"
      confirmErrorToast={false}
      confirmOnEnter={false}
      testIdBase="undo-restore"
      data-testid="undo-restore-dialog"
      onConfirm={handleConfirm}
      onCancel={onClose}
    />
  );
}

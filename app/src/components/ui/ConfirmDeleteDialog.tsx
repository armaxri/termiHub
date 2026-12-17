import { ConfirmDialog } from "./ConfirmDialog";
import type { ConfirmDontAskAgain } from "./ConfirmDialog";

interface ConfirmDeleteDialogProps {
  open: boolean;
  /** What is deleted, as a question. */
  title?: string;
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
  /** Optional "don't ask again" opt-out (only for deletes that can be undone). */
  dontAskAgain?: ConfirmDontAskAgain;
}

/**
 * The one delete confirmation (#7909): every saved-item list asks through it
 * (via `useUndoableDelete`), and so do the confirm-only file deletes. Its
 * wording comes from `deleteConfirmTitle` / `deleteConfirmMessage`.
 */
export function ConfirmDeleteDialog({
  open,
  title = "Confirm delete",
  message,
  onConfirm,
  onCancel,
  dontAskAgain,
}: ConfirmDeleteDialogProps) {
  return (
    <ConfirmDialog
      open={open}
      title={title}
      variant="danger"
      message={message}
      confirmLabel="Delete"
      confirmVariant="danger"
      testIdBase="confirm-delete"
      data-testid="confirm-delete-dialog"
      onConfirm={onConfirm}
      onCancel={onCancel}
      dontAskAgain={dontAskAgain}
    />
  );
}

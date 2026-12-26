import { useCallback, type ReactNode } from "react";
import { ConfirmDialog, type ConfirmAlternateAction } from "@/components/ui";
import { errorMessage } from "@/utils/errorMessage";
import type { StoredDataDialogControl } from "./StoredDataRow";

/** Props for {@link StoredDataConfirm}. */
export interface StoredDataConfirmProps extends StoredDataDialogControl {
  /** Dialog title, a question naming the action. */
  title: string;
  /** What goes (with counts) and what stays. */
  message: ReactNode;
  /** Confirm button label. */
  confirmLabel: string;
  /** Removes the data; a rejection is reported through `onError`. */
  run: () => Promise<void>;
  /** Disable the confirm button (e.g. nothing found to remove). */
  confirmDisabled?: boolean;
  /** Optional third choice, e.g. "Back up first". */
  alternateAction?: ConfirmAlternateAction;
  /** Test id base forwarded to the {@link ConfirmDialog}. */
  testIdBase: string;
}

/**
 * The danger confirmation behind a Settings ▸ Stored data action (#6814): it
 * runs the removal on confirm, then reports success or failure to the row,
 * which shows it in place.
 */
export function StoredDataConfirm({
  open,
  onClose,
  onCleared,
  onError,
  title,
  message,
  confirmLabel,
  run,
  confirmDisabled,
  alternateAction,
  testIdBase,
}: StoredDataConfirmProps) {
  const handleConfirm = useCallback(async () => {
    try {
      await run();
      onCleared();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      onClose();
    }
  }, [run, onClose, onCleared, onError]);

  return (
    <ConfirmDialog
      confirmVariant="danger"
      open={open}
      title={title}
      variant="danger"
      message={message}
      confirmLabel={confirmLabel}
      confirmErrorToast={false}
      confirmDisabled={confirmDisabled}
      alternateAction={alternateAction}
      testIdBase={testIdBase}
      onConfirm={handleConfirm}
      onCancel={onClose}
    />
  );
}

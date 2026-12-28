import { useCallback } from "react";
import { useAppStore } from "@/store/appStore";
import { ConfirmDialog } from "@/components/ui";
import { errorMessage } from "@/utils/errorMessage";

/**
 * The one confirmation text for clearing a recent list (#6810, #9780): how
 * many entries go, named `noun.one` / `noun.many`, and how many of them are
 * pinned.
 */
export function clearHistoryMessage(
  total: number,
  noun: { one: string; many: string },
  pinned = 0
): string {
  const entries = total === 1 ? `1 ${noun.one}` : `all ${total} ${noun.many}`;
  const pinnedPart = pinned > 0 ? `, including ${pinned} pinned` : "";
  return `Remove ${entries}${pinnedPart}? This cannot be undone.`;
}

/**
 * The confirmation text for clearing the session history, naming how many
 * recorded sessions go and how many of them are pinned (#6810).
 */
export function clearSessionHistoryMessage(total: number, pinned: number): string {
  return clearHistoryMessage(total, { one: "recorded session", many: "recorded sessions" }, pinned);
}

/** Props for {@link ClearSessionHistoryDialog}. */
export interface ClearSessionHistoryDialogProps {
  /** Whether the dialog is shown. */
  open: boolean;
  /** Closes the dialog: called on Cancel and right before clearing. */
  onClose: () => void;
  /** Called once the history has been cleared. */
  onCleared?: () => void;
  /** Called with the reason when clearing failed. */
  onError: (message: string) => void;
}

/**
 * The one "Clear session history" confirmation, shared by the Recent Sessions
 * sidebar and Settings ▸ Sessions so the wording and pinned-entry handling
 * cannot drift (#6810). Clearing removes every entry, pinned ones included.
 */
export function ClearSessionHistoryDialog({
  open,
  onClose,
  onCleared,
  onError,
}: ClearSessionHistoryDialogProps) {
  const history = useAppStore((s) => s.sessionHistory);
  const clearSessionHistory = useAppStore((s) => s.clearSessionHistory);
  const pinned = history.filter((entry) => entry.pinned).length;

  const handleConfirm = useCallback(() => {
    onClose();
    void clearSessionHistory().then(
      () => onCleared?.(),
      (err: unknown) => onError(errorMessage(err))
    );
  }, [clearSessionHistory, onClose, onCleared, onError]);

  return (
    <ConfirmDialog
      confirmVariant="danger"
      open={open}
      title="Clear session history?"
      variant="danger"
      message={clearSessionHistoryMessage(history.length, pinned)}
      confirmLabel="Clear history"
      testIdBase="clear-session-history"
      onConfirm={handleConfirm}
      onCancel={onClose}
    />
  );
}

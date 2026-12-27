import { useCallback, useState, type ReactNode } from "react";
import { Button, InlineStatus } from "@/components/ui";
import { ClearDataButton } from "./ClearDataButton";
import { SettingsField } from "./SettingsField";

/**
 * What a {@link StoredDataRow} hands its confirmation dialog: the shared
 * clear-history dialogs (#6810) and {@link StoredDataConfirm} take exactly
 * these, so every row asks and reports the same way.
 */
export interface StoredDataDialogControl {
  /** Whether the dialog is shown. */
  open: boolean;
  /** Closes the dialog. */
  onClose: () => void;
  /** Called once the data has been removed. */
  onCleared: () => void;
  /** Called with the reason when removing failed. */
  onError: (message: string) => void;
}

/** Props for {@link StoredDataRow}. */
export interface StoredDataRowProps {
  /** What kind of data this is, e.g. "Session history". */
  label: string;
  /** What is stored now, e.g. "42 recorded sessions, 3 pinned". */
  hint: string;
  /** The button label, from `CLEAR_ACTION_LABELS`, e.g. "Clear session history". */
  actionLabel: string;
  /**
   * The action is not a removal (Reset all settings): a plain button without
   * the clear glyph. Every other row draws the shared {@link ClearDataButton}.
   */
  notRemoval?: boolean;
  /** Disable the action (nothing stored, or not reachable right now). */
  disabled?: boolean;
  /**
   * Shown beside the button once the data has been removed. Left out when an
   * Undo toast reports the result instead (Reset all settings, #9433).
   */
  successMessage?: string;
  /** Called after a successful clear, e.g. to refresh a count. */
  onCleared?: () => void;
  /** The confirmation dialog, given its open state and result callbacks. */
  renderDialog: (control: StoredDataDialogControl) => ReactNode;
  /** Test id of the button; the status line is `<id>-status`, the hint `<id>-hint`. */
  testId: string;
  /** The row's `data-settings-anchor` (#8736), e.g. `settingAnchor("storedDataSshHostKeys")`. */
  anchor?: string;
}

/**
 * One clear/forget row (#6814, #8405): the kind of data, what is stored now,
 * and one action that asks first and reports its result in place. Settings ▸
 * Stored data lists every kind with it, and Settings ▸ Sessions renders the
 * same rows for its histories, so a clear looks and behaves the same on both.
 */
export function StoredDataRow({
  label,
  hint,
  actionLabel,
  notRemoval,
  disabled,
  successMessage,
  onCleared,
  renderDialog,
  testId,
  anchor,
}: StoredDataRowProps) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ kind: "success" | "error"; message: string } | null>(null);

  const handleClose = useCallback(() => setOpen(false), []);
  const handleCleared = useCallback(() => {
    setResult(successMessage ? { kind: "success", message: successMessage } : null);
    onCleared?.();
  }, [successMessage, onCleared]);
  const handleError = useCallback(
    (message: string) => setResult({ kind: "error", message: `Couldn't remove it: ${message}` }),
    []
  );

  const buttonProps = {
    disabled,
    "data-testid": testId,
    onClick: () => {
      setResult(null);
      setOpen(true);
    },
  };

  return (
    <SettingsField
      anchor={anchor}
      label={label}
      hint={hint}
      hintTestId={`${testId}-hint`}
      actions={
        <>
          {notRemoval ? (
            <Button variant="secondary" size="sm" {...buttonProps}>
              {actionLabel}
            </Button>
          ) : (
            <ClearDataButton {...buttonProps}>{actionLabel}</ClearDataButton>
          )}
          <InlineStatus
            kind={result?.kind ?? "success"}
            message={result?.message ?? null}
            testId={`${testId}-status`}
          />
          {renderDialog({
            open,
            onClose: handleClose,
            onCleared: handleCleared,
            onError: handleError,
          })}
        </>
      }
    />
  );
}

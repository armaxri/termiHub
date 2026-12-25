import type { KeyBinding, KeyCombo } from "@/types/keybindings";
import { Button } from "@/components/ui";
import { InlineStatus } from "@/components/ui/InlineStatus";
import { quoteName } from "@/utils/joinWords";

/** A message shown under one row after recording or resetting it (#5842, #8910). */
export interface RowNotice {
  text: string;
  /** Set when the new shortcut is taken: the row offers Cancel · Reassign. */
  conflict?: {
    combo: KeyCombo | KeyCombo[];
    other: KeyBinding;
    /** From Reset to default (#8910): Reassign restores the default. */
    reset?: boolean;
  };
}

export interface KeybindingNoticeRowProps {
  notice: RowNotice;
  /** Go to the action that already has the shortcut (#8406). */
  onShowConflict?: () => void;
  /** Take the conflicting shortcut from the other action and give it to this one. */
  onReassign: () => void;
  /** Close the notice and keep every binding as it was. */
  onDismiss: () => void;
}

/**
 * The line under a row whose recording was refused or whose new shortcut, or
 * default on Reset to default (#8910), is taken (#5842): Cancel · Reassign for
 * a taken one, Close otherwise.
 */
export function KeybindingNoticeRow({
  notice,
  onShowConflict,
  onReassign,
  onDismiss,
}: KeybindingNoticeRowProps) {
  return (
    <tr className="keyboard-settings__notice-row">
      <td colSpan={3}>
        {/* A refused or taken shortcut is a warning: the shared inline
            status line, with its glyph, never the colour alone (#8406). */}
        <div className="keyboard-settings__conflict" data-testid="keyboard-settings-conflict">
          <InlineStatus
            kind="warning"
            role="alert"
            message={
              notice.conflict && onShowConflict ? (
                <>
                  {notice.text}{" "}
                  <Button
                    variant="link"
                    size="sm"
                    onClick={onShowConflict}
                    data-testid="keybinding-conflict-show"
                  >
                    {`Show ${quoteName(notice.conflict.other.label)}`}
                  </Button>
                </>
              ) : (
                notice.text
              )
            }
          />
          <span className="keyboard-settings__conflict-actions">
            {notice.conflict ? (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={onDismiss}
                  data-testid="keybinding-conflict-cancel"
                >
                  Cancel
                </Button>
                <Button size="sm" onClick={onReassign} data-testid="keybinding-conflict-reassign">
                  Reassign
                </Button>
              </>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                onClick={onDismiss}
                data-testid="keybinding-notice-close"
              >
                Close
              </Button>
            )}
          </span>
        </div>
      </td>
    </tr>
  );
}

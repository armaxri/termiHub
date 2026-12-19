/**
 * Dialog shown at startup when corrupt config files were recovered.
 *
 * Lists the recovery actions taken (reset, dropped entries, etc.) and
 * provides expandable technical details for each warning.
 */

import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Modal, Button, Disclosure } from "@/components/ui";
import { RecoveryWarning } from "@/types/connection";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./RecoveryDialog.css";

interface RecoveryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  warnings: RecoveryWarning[];
}

export function RecoveryDialog({ open, onOpenChange, warnings }: RecoveryDialogProps) {
  if (warnings.length === 0) return null;

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      data-testid="recovery-dialog"
      title={
        <span className="recovery-dialog__title-row">
          <MEANING_ICONS.failure
            size={ICON_SIZE.lg}
            className={`recovery-dialog__icon ${MEANING_TONE_CLASS.failure}`}
          />
          Configuration recovery
        </span>
      }
      footer={
        <Button
          variant="primary"
          onClick={() => onOpenChange(false)}
          data-testid="recovery-dialog-close"
        >
          Close
        </Button>
      }
    >
      <div className="recovery-dialog__body">
        <p className="recovery-dialog__description">
          Some configuration files were corrupt and have been repaired. A backup of the original
          files has been saved.
        </p>
        <ul className="recovery-dialog__warnings">
          {warnings.map((warning, i) => (
            <li key={i} className="recovery-dialog__warning">
              <span className="recovery-dialog__file-name">{warning.fileName}</span>
              <span className="recovery-dialog__message">{warning.message}</span>
              {warning.details && (
                <Disclosure className="recovery-dialog__details" summary="Technical details">
                  <code className="recovery-dialog__raw">{warning.details}</code>
                </Disclosure>
              )}
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}

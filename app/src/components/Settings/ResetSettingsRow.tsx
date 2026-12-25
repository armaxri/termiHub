import { useCallback, useState } from "react";
import type { SettingsUpdate } from "./GeneralSettings";
import { BackupExportDialog } from "./BackupExportDialog";
import { resetSettingsToDefaults } from "./storedData";
import { applySettingsResetLive, broadcastSettingsReset } from "@/store/settingsResetLive";
import { StoredDataConfirm } from "./StoredDataConfirm";
import { StoredDataRow } from "./StoredDataRow";

/** The reset confirmation: what goes back to defaults and what stays. */
export const RESET_SETTINGS_MESSAGE =
  "Every preference goes back to how termiHub ships: appearance, terminal, keyboard " +
  "shortcuts, layout and the rest. Connections, saved passwords, automations, imported " +
  "workspace confirmations and your custom themes stay. This cannot be undone.";

interface ResetSettingsRowProps {
  /** The settings panel's change handler, so the reset saves like any edit. */
  onChange: (update: SettingsUpdate) => void;
  /** The row's `data-settings-anchor` (#8736), e.g. `settingAnchor("storedDataSshHostKeys")`. */
  anchor?: string;
}

/**
 * "Reset all settings to defaults" (#6814): asks first, says what stays, and
 * offers "Back up first", which opens the existing Back up dialog.
 */
export function ResetSettingsRow({ onChange, anchor }: ResetSettingsRowProps) {
  const [backupOpen, setBackupOpen] = useState(false);

  const run = useCallback(async () => {
    // Shortcuts and layout live in memory from startup: put them back first, so
    // nothing writes the old ones back over the reset (#7138), then save the
    // reset document and tell the other windows.
    applySettingsResetLive();
    onChange((prev) => resetSettingsToDefaults(prev));
    await broadcastSettingsReset();
  }, [onChange]);

  return (
    <>
      <StoredDataRow
        label="Reset all settings to defaults"
        hint="Connections, saved passwords and automations stay."
        actionLabel="Reset all settings"
        notRemoval
        successMessage="All settings reset to defaults"
        testId="stored-data-reset-settings"
        anchor={anchor}
        renderDialog={(control) => (
          <StoredDataConfirm
            {...control}
            title="Reset all settings to defaults?"
            message={RESET_SETTINGS_MESSAGE}
            confirmLabel="Reset all settings"
            run={run}
            alternateAction={{
              label: "Back up first",
              onClick: () => {
                control.onClose();
                setBackupOpen(true);
              },
            }}
            testIdBase="stored-data-reset-settings-confirm"
          />
        )}
      />
      <BackupExportDialog open={backupOpen} onOpenChange={setBackupOpen} />
    </>
  );
}

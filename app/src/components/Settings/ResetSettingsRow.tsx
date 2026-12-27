import { useCallback, useContext, useState } from "react";
import type { AppSettings } from "@/types/connection";
import { DEFAULT_LAYOUT } from "@/types/connection";
import { diffSettings, type SettingsPatch } from "@/store/settingsPatch";
import {
  applySettingsResetLive,
  applySettingsUndoLive,
  broadcastSettingsReset,
  broadcastSettingsResetUndo,
  snapshotSettingsLive,
  type LiveSettingsSnapshot,
} from "@/store/settingsResetLive";
import { showUndoToast } from "@/utils/undoableDelete";
import type { SettingsUpdate } from "./GeneralSettings";
import { BackupExportDialog } from "./BackupExportDialog";
import { resetSettingsToDefaults } from "./storedData";
import { SettingsResetContext } from "./settingsResetUndo";
import { StoredDataConfirm } from "./StoredDataConfirm";
import { StoredDataRow } from "./StoredDataRow";

/** The reset confirmation: what goes back to defaults and what stays. */
export const RESET_SETTINGS_MESSAGE =
  "Every preference goes back to how termiHub ships: appearance, terminal, keyboard " +
  "shortcuts, layout and the rest. Connections, saved passwords, automations, imported " +
  "workspace confirmations and your custom themes stay.";

/** What the reset reports: the Undo toast's message, or the row's status without one. */
export const RESET_SETTINGS_DONE_MESSAGE = "All settings reset to defaults";

/** Test id of the Undo toast after "Reset all settings" (#9433). */
export const RESET_ALL_UNDO_TEST_ID = "settings-reset-all-undo-toast";

/**
 * The fields the Undo of "Reset all settings" puts back (#9433): every field
 * the reset changed in `before`, and the shortcuts and layout as they were in
 * effect (a layout write that still waited is not in `before` yet).
 */
export function resetAllUndoPatch(before: AppSettings, live: LiveSettingsSnapshot): SettingsPatch {
  const patch = diffSettings(resetSettingsToDefaults(before), before);
  const layoutChanged = JSON.stringify(live.layout) !== JSON.stringify(DEFAULT_LAYOUT);
  return {
    ...patch,
    keybindingOverrides: live.keybindingOverrides.length > 0 ? live.keybindingOverrides : undefined,
    ...(before.layout !== undefined || layoutChanged ? { layout: live.layout } : {}),
  };
}

interface ResetSettingsRowProps {
  /** The settings panel's change handler, so the reset saves like any edit. */
  onChange: (update: SettingsUpdate) => void;
  /** The row's `data-settings-anchor` (#8736), e.g. `settingAnchor("storedDataSshHostKeys")`. */
  anchor?: string;
}

/**
 * "Reset all settings to defaults" (#6814): asks first, says what stays, and
 * offers "Back up first", which opens the existing Back up dialog. Like every
 * other reset in Settings it then offers Undo (#9433), which puts back the
 * settings, the shortcuts and the layout in this and every other window.
 */
export function ResetSettingsRow({ onChange, anchor }: ResetSettingsRowProps) {
  const [backupOpen, setBackupOpen] = useState(false);
  const api = useContext(SettingsResetContext);

  const run = useCallback(async () => {
    const before = api?.snapshot();
    const live = snapshotSettingsLive();
    // Shortcuts and layout live in memory from startup: put them back first, so
    // nothing writes the old ones back over the reset (#7138), then save the
    // reset document and tell the other windows.
    applySettingsResetLive();
    onChange((prev) => resetSettingsToDefaults(prev));
    await broadcastSettingsReset();
    if (!api || !before) return;
    const undo = resetAllUndoPatch(before, live);
    // The toast speaks for itself, so the row shows no status beside it (#9025).
    showUndoToast(RESET_SETTINGS_DONE_MESSAGE, {
      testId: RESET_ALL_UNDO_TEST_ID,
      onUndo: () => {
        applySettingsUndoLive(live);
        api.restore(undo);
        void broadcastSettingsResetUndo(live);
      },
    });
  }, [api, onChange]);

  return (
    <>
      <StoredDataRow
        label="Reset all settings to defaults"
        hint="Connections, saved passwords and automations stay."
        actionLabel="Reset all settings"
        notRemoval
        successMessage={api ? undefined : RESET_SETTINGS_DONE_MESSAGE}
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

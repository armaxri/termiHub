import { useCallback, useState } from "react";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import type { SettingsUpdate } from "./GeneralSettings";
import { BackupExportDialog, SETTINGS_ONLY_SECTIONS } from "./BackupExportDialog";
import { BackupRestoreDialog } from "./BackupRestoreDialog";
import { FileTransferActions } from "./FileTransferActions";
import { SettingsField } from "./SettingsField";
import { ShortcutFileTransferField } from "./ShortcutFileTransferField";
import { ThemeFileTransferField } from "./ThemeFileTransferField";
import { settingAnchor } from "./settingsAnchors";
import { useKeybindingFileTransfer } from "./useKeybindingFileTransfer";
import { useThemeFileTransfer } from "./useThemeFileTransfer";

export { THEME_EXPORT_EMPTY_HINT } from "./ThemeFileTransferField";

/**
 * Settings ▸ Import & migration ▸ your preferences (#8914): settings only,
 * keyboard shortcuts and themes, beside connections, automations and
 * workspaces. Each row runs the same code as its home page: the settings row
 * opens Back up and Restore with only Settings ticked, worded as "Export
 * settings" / "Import settings" (#8987), the shortcut row shares
 * Keyboard's handlers (with the #8911 preview) and the theme row shares
 * Appearance's.
 */
export function PreferenceFileSettings() {
  const settings = useProjectedSettings();
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);
  // The theme import touches only the themes: apply them to the freshest settings.
  const changeThemes = useCallback(
    (update: SettingsUpdate) =>
      void updateSettingsWith((s) => {
        const next = typeof update === "function" ? update(s) : update;
        return { ...s, customThemes: next.customThemes, theme: next.theme };
      }),
    [updateSettingsWith]
  );
  const shortcuts = useKeybindingFileTransfer();
  const themes = useThemeFileTransfer(settings, changeThemes);
  const [backupOpen, setBackupOpen] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);

  return (
    <>
      <section className="import-migration__group" data-testid="import-migration-settings-only">
        <SettingsField
          anchor={settingAnchor("importExportSettings")}
          label="Import / export settings"
          hint="Your preferences only: appearance, terminal, keyboard and the rest. No connections or passwords."
          actions={
            <FileTransferActions
              noun="settings"
              onImport={() => setRestoreOpen(true)}
              onExport={() => setBackupOpen(true)}
              importTestId="import-migration-settings-import-btn"
              exportTestId="import-migration-settings-export-btn"
            />
          }
        />
      </section>

      <section className="import-migration__group" data-testid="import-migration-shortcuts">
        <ShortcutFileTransferField
          transfer={shortcuts}
          anchor={settingAnchor("importExportShortcuts")}
          importTestId="import-migration-shortcuts-import-btn"
          exportTestId="import-migration-shortcuts-export-btn"
          emptyTestId="import-migration-shortcuts-empty"
        />
      </section>

      <section className="import-migration__group" data-testid="import-migration-themes">
        <ThemeFileTransferField
          transfer={themes}
          anchor={settingAnchor("importExportThemes")}
          importTestId="import-migration-themes-import-btn"
          exportTestId="import-migration-themes-export-btn"
          emptyTestId="import-migration-themes-empty"
        />
      </section>

      {shortcuts.importDialog}
      <BackupExportDialog
        open={backupOpen}
        onOpenChange={setBackupOpen}
        preset={SETTINGS_ONLY_SECTIONS}
        purpose="settings"
      />
      <BackupRestoreDialog
        open={restoreOpen}
        onOpenChange={setRestoreOpen}
        preset={SETTINGS_ONLY_SECTIONS}
        purpose="settings"
      />
    </>
  );
}

import { useCallback, useState } from "react";
import { ExportIcon, ImportIcon } from "@/components/ui/transferIcons";
import { Button } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import type { AppSettings } from "@/types/connection";
import { BackupExportDialog, SETTINGS_ONLY_SECTIONS } from "./BackupExportDialog";
import { BackupRestoreDialog } from "./BackupRestoreDialog";
import { SettingsField } from "./SettingsField";
import { settingAnchor } from "./settingsAnchors";
import { useKeybindingFileTransfer } from "./useKeybindingFileTransfer";
import { useThemeFileTransfer } from "./useThemeFileTransfer";

import { ICON_SIZE } from "@/components/ui/iconSize";

/** Why "Export theme…" is unavailable: it saves the custom theme in use. */
export const THEME_EXPORT_NEEDS_CUSTOM_HINT =
  "To export a theme, pick a custom theme under Appearance first.";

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
    (next: AppSettings) =>
      void updateSettingsWith((s) => ({
        ...s,
        customThemes: next.customThemes,
        theme: next.theme,
      })),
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
            <>
              <Button
                variant="secondary"
                size="sm"
                icon={<ImportIcon size={ICON_SIZE.sm} />}
                onClick={() => setRestoreOpen(true)}
                data-testid="import-migration-settings-import-btn"
              >
                Import settings…
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<ExportIcon size={ICON_SIZE.sm} />}
                onClick={() => setBackupOpen(true)}
                data-testid="import-migration-settings-export-btn"
              >
                Export settings…
              </Button>
            </>
          }
        />
      </section>

      <section className="import-migration__group" data-testid="import-migration-shortcuts">
        <SettingsField
          anchor={settingAnchor("importExportShortcuts")}
          label="Import / export keyboard shortcuts"
          hint="Move your custom keyboard shortcuts as a JSON file. You see what changes before anything is replaced."
          actions={
            <>
              <Button
                variant="secondary"
                size="sm"
                icon={<ImportIcon size={ICON_SIZE.sm} />}
                onClick={shortcuts.importShortcuts}
                data-testid="import-migration-shortcuts-import-btn"
              >
                Import shortcuts…
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<ExportIcon size={ICON_SIZE.sm} />}
                onClick={shortcuts.exportShortcuts}
                data-testid="import-migration-shortcuts-export-btn"
              >
                Export shortcuts…
              </Button>
            </>
          }
        />
      </section>

      <section className="import-migration__group" data-testid="import-migration-themes">
        <SettingsField
          anchor={settingAnchor("importExportThemes")}
          label="Import / export themes"
          hint={
            <>
              <span className="import-migration__line">
                Move a custom theme as a JSON file. An imported theme is added and used at once.
              </span>
              {!themes.selectedCustom && (
                <span
                  id="import-migration-themes-needs-custom"
                  className="import-migration__line import-migration__hint"
                  data-testid="import-migration-themes-needs-custom"
                >
                  {THEME_EXPORT_NEEDS_CUSTOM_HINT}
                </span>
              )}
            </>
          }
          actions={
            <>
              <Button
                variant="secondary"
                size="sm"
                icon={<ImportIcon size={ICON_SIZE.sm} />}
                onClick={() => void themes.importTheme()}
                data-testid="import-migration-themes-import-btn"
              >
                Import theme…
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<ExportIcon size={ICON_SIZE.sm} />}
                onClick={() => void themes.exportTheme()}
                disabled={!themes.selectedCustom}
                aria-describedby={
                  themes.selectedCustom ? undefined : "import-migration-themes-needs-custom"
                }
                data-testid="import-migration-themes-export-btn"
              >
                Export theme…
              </Button>
            </>
          }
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

import { useState } from "react";
import { ExportIcon } from "@/components/ui/transferIcons";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Button } from "@/components/ui";
import { RestoredOffDialog } from "@/components/RestoredOff/RestoredOffDialog";
import { useRestoredOff } from "@/components/RestoredOff/useRestoredOff";
import { BackupExportDialog, type BackupSaved } from "./BackupExportDialog";
import { BackupRestoreDialog } from "./BackupRestoreDialog";
import { BackupSavedLine } from "./BackupSavedLine";
import { KeptSafetyCopy } from "./KeptSafetyCopy";
import { LastBackupLine } from "./LastBackupLine";
import { OlderPasswordImport } from "./OlderPasswordImport";
import "./CredentialVault.css";
import { SettingsField } from "./SettingsField";
import { SettingsPageLink } from "./SettingsPageLink";
import { SettingsSectionHeading } from "./SettingsSectionHeading";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { settingAnchor } from "./settingsAnchors";
import { BACKUP_ROW_HINT } from "./backupContents";
/** "2 restored entries that start by themselves are still off." */
export function restoredOffText(count: number): string {
  return count === 1
    ? "1 restored entry that starts by itself is still off."
    : `${count} restored entries that start by themselves are still off.`;
}

interface BackupRestoreSettingsProps {
  /** The matched registry ids during a search; undefined shows everything. */
  visibleFields?: Set<string>;
}

/**
 * Settings → Backup & restore: back up all app data — connections,
 * settings (incl. themes and keyboard shortcuts), workspaces, macros,
 * workflows, tunnels, embedded servers, network tools, plugins, trusted host
 * keys and, optionally, the saved passwords — to one file, and restore it. The
 * row says so in {@link BACKUP_ROW_HINT}, shared with Import & migration (#9433). It is the one backup flow
 * (#5860): Security links here, and an older passwords-only export is
 * restored here too ({@link OlderPasswordImport}).
 */
export function BackupRestoreSettings({ visibleFields }: BackupRestoreSettingsProps) {
  const [exportOpen, setExportOpen] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [offOpen, setOffOpen] = useState(false);
  const [saved, setSaved] = useState<BackupSaved | null>(null);
  const { entries, setEntries } = useRestoredOff();

  // A search shows the backup only when it matches, like every gated page
  // (#8404), and only the older-export row when the search names just that (#8451).
  const whole = !visibleFields || visibleFields.has("backupRestore");
  const olderExport = whole || visibleFields?.has("backupOlderPasswordExport") === true;
  if (!olderExport) return null;

  return (
    <div className="settings-panel__section" data-testid="backup-restore-settings">
      <SettingsSectionHeading>Backup &amp; restore</SettingsSectionHeading>
      {whole && (
        <>
          <SettingsField
            anchor={settingAnchor("backupRestore")}
            label="Everything in one file"
            hint={BACKUP_ROW_HINT}
            hintTestId="backup-restore-description"
            actions={
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<ExportIcon size={ICON_SIZE.sm} />}
                  onClick={() => setExportOpen(true)}
                  data-testid="backup-export-btn"
                >
                  Back up…
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<MEANING_ICONS.restoreBackup size={ICON_SIZE.sm} />}
                  onClick={() => setRestoreOpen(true)}
                  data-testid="backup-restore-btn"
                >
                  Restore…
                </Button>
              </>
            }
          >
            <div className="backup-restore__status">
              {/* Whether the setup is protected, at a glance (#8577). */}
              <LastBackupLine />
              {/* The saved backup shows here, not in a toast over the page (#8117). */}
              <BackupSavedLine saved={saved} />
            </div>
          </SettingsField>
          {/* The narrower moves live on the other page; say so, with a way there (#6480). */}
          <p
            className="settings-panel__description settings-panel__link-line"
            data-testid="backup-restore-import-link-line"
          >
            To move only connections or automations, use Import &amp; migration.
            <SettingsPageLink to={{ category: "import" }} data-testid="backup-restore-import-link">
              Open import &amp; migration
            </SettingsPageLink>
          </p>
          <KeptSafetyCopy />
          {entries.length > 0 && (
            <div className="backup-restore__still-off" data-testid="backup-restored-off">
              <SettingsField
                label="Restored, still off"
                hint={restoredOffText(entries.length)}
                actions={
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setOffOpen(true)}
                    data-testid="backup-restored-off-review"
                  >
                    Review…
                  </Button>
                }
              />
            </div>
          )}
        </>
      )}
      <OlderPasswordImport />
      <RestoredOffDialog
        open={offOpen}
        entries={entries}
        onLater={() => setOffOpen(false)}
        onDone={(left) => {
          setEntries(left);
          if (left.length === 0) setOffOpen(false);
        }}
      />
      <BackupExportDialog open={exportOpen} onOpenChange={setExportOpen} onSaved={setSaved} />
      <BackupRestoreDialog open={restoreOpen} onOpenChange={setRestoreOpen} />
    </div>
  );
}

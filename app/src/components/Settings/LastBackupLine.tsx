import { BreakableToken } from "@/components/ui";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import type { LastBackup } from "@/types/generated/LastBackup";
import { formatDateTime } from "@/utils/formatters";

/** "Last backup: Dec 20, 2026, 9:30 AM · termihub-backup.json", or "Never backed up". */
export function lastBackupText(last: LastBackup | null | undefined): string {
  const when = last ? formatDateTime(last.time) : "";
  return last && when ? `Last backup: ${when} · ${last.fileName}` : "Never backed up";
}

/**
 * When this machine last saved a backup, and to which file (#8577), on the
 * Backup row of Settings ▸ Backup & restore: the page says at a glance whether
 * the setup is protected. The backend records it once a backup file verified
 * (`save_backup_file`) and folds it into the settings, so the line updates
 * right after Back up.
 */
export function LastBackupLine() {
  const last = useProjectedSettings().lastBackup;
  const when = last ? formatDateTime(last.time) : "";
  return (
    <p className="settings-form__hint backup-restore__last" data-testid="backup-last">
      {last && when ? (
        <>
          Last backup: {when} · <BreakableToken text={last.fileName} />
        </>
      ) : (
        lastBackupText(null)
      )}
    </p>
  );
}

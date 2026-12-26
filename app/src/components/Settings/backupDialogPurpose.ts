/**
 * What the shared Back up and Restore dialogs are opened for (#8987): a whole
 * backup, or the settings alone from Settings ▸ Import & migration ("Export
 * settings…" / "Import settings…", #8914). Same dialogs, same code; only the
 * words and the defaults that follow from "a settings file" differ.
 */
export type BackupDialogPurpose = "backup" | "settings";

/** The words and defaults of one purpose. */
export interface BackupDialogCopy {
  /** The export dialog's title. */
  exportTitle: string;
  /** The start of the default file name, before the date. */
  fileStem: string;
  /** The file-type name in the Save and Open pickers. */
  fileFilterName: string;
  /** The export's last-step button, and its label while it works. */
  saveLabel: string;
  savePendingLabel: string;
  /** "Backup saved to …": the noun that starts the saved line. */
  savedNoun: string;
  /** The export steps' names: what to include, and the passphrase. */
  chooseStepName: string;
  passphraseStepName: string;
  /** Whether "Save without a passphrase" starts ticked (when the parts allow it). */
  plainByDefault: boolean;
  /** The note above the passphrase fields when the file is locked. */
  lockedRule: string;
  /** The note when the file is saved without a passphrase. */
  plainWarning: string;
  /** The restore dialog's title. */
  restoreTitle: string;
  /** The restore dialog's first line. */
  restoreLead: string;
  /** The line under the preview when termiHub restarts. */
  restartNote: string;
  /** The restore button: with a restart, and without. */
  restoreRestartLabel: string;
  restoreLabel: string;
  /** The toast before the restart. */
  restoredRestarting: string;
  /** "Empty in this backup: …": the place the empty kinds are named for. */
  emptyIn: string;
}

export const BACKUP_DIALOG_COPY: Record<BackupDialogPurpose, BackupDialogCopy> = {
  backup: {
    exportTitle: "Back up",
    fileStem: "termihub-backup",
    fileFilterName: "termiHub backup",
    saveLabel: "Save backup…",
    savePendingLabel: "Creating backup…",
    savedNoun: "Backup",
    chooseStepName: "What to back up",
    passphraseStepName: "Backup passphrase",
    plainByDefault: false,
    lockedRule:
      "Everything in this file is locked with the backup passphrase. You need it to restore the backup. If you forget it, the backup cannot be recovered.",
    plainWarning:
      "Without a passphrase, anyone who gets the file can read your connection hosts, usernames and settings.",
    restoreTitle: "Restore backup",
    restoreLead: "Nothing is changed until you review the backup and confirm the restore.",
    restartNote: "termiHub restarts to finish the restore, and asks first if open work would end.",
    restoreRestartLabel: "Restore and restart",
    restoreLabel: "Restore",
    restoredRestarting: "Backup restored — termiHub is restarting to load it.",
    emptyIn: "this backup",
  },
  settings: {
    exportTitle: "Export settings",
    fileStem: "termihub-settings",
    fileFilterName: "termiHub settings",
    saveLabel: "Save settings…",
    savePendingLabel: "Saving settings…",
    savedNoun: "Settings",
    chooseStepName: "What to export",
    passphraseStepName: "Passphrase",
    plainByDefault: true,
    lockedRule:
      "Everything in this file is locked with the passphrase. You need it to import the file. If you forget it, the file cannot be read.",
    plainWarning: "Without a passphrase, anyone who gets the file can read what it holds.",
    restoreTitle: "Import settings",
    restoreLead: "Nothing is changed until you review the file and confirm the import.",
    restartNote: "Settings load on restart. termiHub asks first if open work would end.",
    restoreRestartLabel: "Import and restart",
    restoreLabel: "Import",
    restoredRestarting: "Settings imported — termiHub is restarting to load them.",
    emptyIn: "this file",
  },
};

/** Default file name, dated so successive files don't collide. */
export function defaultBackupFileName(
  purpose: BackupDialogPurpose = "backup",
  now: Date = new Date()
): string {
  return `${BACKUP_DIALOG_COPY[purpose].fileStem}-${now.toISOString().slice(0, 10)}.json`;
}

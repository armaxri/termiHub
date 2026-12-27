/**
 * What a backup holds, in one phrase (#9433), so Settings ▸ Backup & restore
 * and Settings ▸ Import & migration describe it the same way. It names the backup's sections (the backend's
 * `backup/sections.rs` and `backup/plugins`) a user is most likely to ask
 * about; the Back up dialog lists every one of them. The search entry keeps
 * its own wording, so "host key" still opens Trusted hosts (#8404).
 */
export const BACKUP_CONTENTS = "connections, settings, plugins, host keys and saved passwords";

/**
 * The Backup & restore row's description: one line, at most
 * {@link BACKUP_ROW_HINT_MAX_CHARS} characters (the product run's rule).
 */
export const BACKUP_ROW_HINT = `Save your ${BACKUP_CONTENTS} to one passphrase-locked file for any computer.`;

/** The longest one-line row description the product run accepts. */
export const BACKUP_ROW_HINT_MAX_CHARS = 120;

/** The Import & migration row that sends a whole move to Backup & restore. */
export const BACKUP_MOVE_HINT = `To move all app data to a new machine (${BACKUP_CONTENTS}), use Backup & restore.`;

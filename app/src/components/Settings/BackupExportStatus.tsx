import { Button, InlineStatus } from "@/components/ui";
import type { VaultError } from "@/types/generated/VaultError";

/** What the status line says when the Save-as picker is cancelled (#8703). */
export const BACKUP_CANCELED_TEXT = "Backup canceled — no file was written.";

/** The way out after a cancelled or failed system authentication (#8703). */
export const WITHOUT_PASSWORDS_LABEL = "Back up without passwords";

/** The export errors of the system-auth sheet (Touch ID, Windows Hello, polkit). */
const SYSTEM_AUTH_ERRORS: ReadonlySet<VaultError["kind"]> = new Set([
  "reauthFailed",
  "reauthUnavailable",
]);

/** Whether a failed export came from the system-auth sheet, so going on without passwords helps. */
export function isSystemAuthError(err: VaultError): boolean {
  return SYSTEM_AUTH_ERRORS.has(err.kind);
}

/** Props for {@link BackupExportStatus}. */
interface BackupExportStatusProps {
  /** Why the last step or save failed; empty when nothing failed. */
  error: string;
  /** A neutral outcome, shown only without an error (a cancelled picker). */
  notice: string;
  /** Offer "Back up without passwords" beside the error (#8703). */
  onWithoutPasswords?: () => Promise<void>;
}

/**
 * The Back up dialog's status line (#5830, #8703): a failure, optionally with
 * the way out of a cancelled system authentication, or a neutral notice.
 * Built on the shared {@link InlineStatus}, with the inline link action the
 * other status lines use.
 */
export function BackupExportStatus({ error, notice, onWithoutPasswords }: BackupExportStatusProps) {
  if (error) {
    return (
      <InlineStatus
        kind="error"
        role="alert"
        message={
          onWithoutPasswords ? (
            <>
              {error}{" "}
              <Button
                variant="link"
                size="sm"
                onClick={onWithoutPasswords}
                errorToast={false}
                data-testid="backup-export-without-passwords"
              >
                {WITHOUT_PASSWORDS_LABEL}
              </Button>
            </>
          ) : (
            error
          )
        }
        testId="backup-export-error"
      />
    );
  }
  if (notice) return <InlineStatus kind="info" message={notice} testId="backup-export-notice" />;
  return null;
}

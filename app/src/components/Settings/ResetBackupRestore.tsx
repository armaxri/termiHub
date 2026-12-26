import { useCallback, useEffect, useState } from "react";
import { History } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import {
  isVaultError,
  isWrongMasterPasswordError,
  listCredentialResetBackups,
  previewCredentialResetRestore,
  restoreCredentialResetBackup,
} from "@/services/api";
import type { ResetBackupInfo } from "@/types/generated/ResetBackupInfo";
import type {
  VaultConflictStrategy,
  VaultImportPreview,
  VaultImportResult,
} from "@/types/credential";
import { Button, InlineStatus, Modal, SecretField, toast } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { errorMessage } from "@/utils/errorMessage";
import { formatAbsoluteTime } from "@/utils/formatters";
import { frontendLog } from "@/utils/frontendLog";
import { useToastAfterClose } from "@/hooks/useToastAfterClose";
import { t, tf } from "@/i18n/catalog";
import { countOf } from "./storedData";
import { ConflictChoice, vaultConflictName } from "./ConflictChoice";
import { SettingsField } from "./SettingsField";
import "./CredentialVault.css";

/** When a kept file's reset happened, as a local date and time, or its name. */
export function resetBackupLabel(backup: ResetBackupInfo): string {
  return formatAbsoluteTime(backup.resetAt) || backup.name;
}

/** One-line summary of a finished restore for the success toast. */
export function resetRestoreSummary(result: VaultImportResult): string {
  const parts = [`${countOf(result.importedCount, "password")} added`];
  if (result.overwrittenCount > 0) parts.push(`${result.overwrittenCount} replaced`);
  if (result.skippedCount > 0) parts.push(`${result.skippedCount} newer kept`);
  if (result.unchangedCount > 0) parts.push(`${result.unchangedCount} already up to date`);
  return `Passwords from before the reset restored: ${parts.join(", ")}.`;
}

/** Why a restore cannot run into the current store right now, or null. */
function blockedReason(mode: string | undefined, status: string | undefined): string | null {
  if (!mode || mode === "none") return t("savedPasswords.resetRestore.storageOff");
  if (mode === "master_password" && status === "unavailable") {
    return t("savedPasswords.resetRestore.setUpFirst");
  }
  return null;
}

/**
 * Settings ▸ Passwords ▸ "Restore passwords from before the reset…" (#9017).
 *
 * Shown only while a `credentials.enc.reset-*` file kept by "Remove saved
 * passwords" exists. The dialog asks for the old master password, previews
 * what the file holds against what is saved now, and merges it in: passwords
 * missing here are added, and a password saved since the reset is kept unless
 * the user picks "Use the versions in the file". Nothing is renamed over the
 * live file and the kept file stays, so a second restore is always possible.
 */
export function ResetBackupRestore() {
  const status = useAppStore((s) => s.credentialStoreStatus);
  const requestUnlock = useAppStore((s) => s.requestUnlock);
  const [backups, setBackups] = useState<ResetBackupInfo[]>([]);
  const [open, setOpen] = useState(false);

  // Re-read whenever the store changes: a reset adds a kept file.
  const mode = status?.mode;
  const storeState = status?.status;
  useEffect(() => {
    let live = true;
    listCredentialResetBackups()
      .then((found) => {
        // A list, or nothing to offer (a missing answer is treated as none).
        if (live) setBackups(Array.isArray(found) ? found : []);
      })
      .catch((err: unknown) => {
        frontendLog("settings", `Could not list kept saved passwords: ${errorMessage(err)}`);
      });
    return () => {
      live = false;
    };
  }, [mode, storeState]);

  const openRestore = useCallback(async () => {
    if (mode === "master_password" && storeState === "locked" && !(await requestUnlock())) {
      return;
    }
    setOpen(true);
  }, [mode, storeState, requestUnlock]);

  if (backups.length === 0) return null;
  const reason = blockedReason(mode, storeState);

  return (
    <div data-testid="reset-backup-restore">
      <SettingsField
        label={t("savedPasswords.resetRestore.label")}
        hint={
          reason ? (
            <span data-testid="reset-backup-restore-blocked">{reason}</span>
          ) : (
            tf("savedPasswords.resetRestore.hint", { when: resetBackupLabel(backups[0]) })
          )
        }
        actions={
          <Button
            variant="secondary"
            size="sm"
            icon={<History size={ICON_SIZE.sm} />}
            onClick={() => void openRestore()}
            disabled={reason !== null}
            data-testid="reset-backup-restore-btn"
          >
            {t("savedPasswords.resetRestore.action")}
          </Button>
        }
      />
      <ResetBackupRestoreDialog open={open} onOpenChange={setOpen} backups={backups} />
    </div>
  );
}

interface ResetBackupRestoreDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The kept files, newest first. The newest is restored. */
  backups: readonly ResetBackupInfo[];
}

/**
 * The restore dialog, in the look of "Restore passwords from an older export":
 * old master password → preview (counts and conflicts, nothing written) →
 * keep or replace what differs → restore (all-or-nothing).
 */
export function ResetBackupRestoreDialog({
  open,
  onOpenChange,
  backups,
}: ResetBackupRestoreDialogProps) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [preview, setPreview] = useState<VaultImportPreview | null>(null);
  const [strategy, setStrategy] = useState<VaultConflictStrategy>("skip");
  const [error, setError] = useState("");
  const afterClose = useToastAfterClose(open);

  // Drop the password and preview whenever the dialog opens or closes.
  useEffect(() => {
    setName(open ? (backups[0]?.name ?? "") : "");
    setPassword("");
    setPreview(null);
    setStrategy("skip");
    setError("");
  }, [open, backups]);

  const failed = useCallback((err: unknown) => {
    if (isWrongMasterPasswordError(err)) setError(t("savedPasswords.wrongMasterPassword"));
    else setError(isVaultError(err) ? err.message : errorMessage(err));
  }, []);

  const handlePreview = useCallback(async () => {
    if (!password) {
      const message = t("savedPasswords.resetRestore.passwordRequired");
      setError(message);
      throw new Error(message);
    }
    setError("");
    try {
      setPreview(await previewCredentialResetRestore(name, password));
    } catch (err) {
      failed(err);
      throw err;
    }
  }, [name, password, failed]);

  const handleRestore = useCallback(async () => {
    setError("");
    try {
      const result = await restoreCredentialResetBackup(name, password, strategy);
      // toast-policy: off-screen — says how many passwords came back; they are not listed here
      afterClose(() => toast.success(resetRestoreSummary(result)));
      onOpenChange(false);
    } catch (err) {
      failed(err);
      throw err;
    }
  }, [name, password, strategy, onOpenChange, afterClose, failed]);

  const kept = backups.find((b) => b.name === name);

  const footer = (
    <>
      <Button variant="secondary" onClick={() => onOpenChange(false)}>
        Cancel
      </Button>
      {preview ? (
        <Button
          key="restore"
          variant="primary"
          onClick={handleRestore}
          errorToast={false}
          pendingLabel="Restoring…"
          data-testid="reset-restore-submit"
        >
          Restore
        </Button>
      ) : (
        <Button
          key="preview"
          type="submit"
          form="reset-restore-form"
          variant="primary"
          onClick={handlePreview}
          errorToast={false}
          pendingLabel="Decrypting…"
          data-testid="reset-restore-preview"
        >
          Preview
        </Button>
      )}
    </>
  );

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={
        <span data-testid="reset-restore-title">{t("savedPasswords.resetRestore.title")}</span>
      }
      footer={footer}
    >
      {!preview ? (
        <form id="reset-restore-form" className="credential-vault__form">
          <p className="credential-vault__note" data-testid="reset-restore-note">
            {tf("savedPasswords.resetRestore.note", {
              when: kept ? resetBackupLabel(kept) : name,
            })}
          </p>
          <SecretField
            label={t("savedPasswords.resetRestore.passwordLabel")}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="off"
            autoFocus
            data-testid="reset-restore-password"
            fieldTestId="reset-restore-password-field"
          />
        </form>
      ) : (
        <div className="credential-vault__form" data-testid="reset-restore-preview-panel">
          <ul className="credential-vault__summary">
            <li data-testid="reset-restore-count-total">
              {countOf(preview.totalCount, "password")} in the kept file
            </li>
            <li data-testid="reset-restore-count-new">{preview.newCount} missing here</li>
            <li>{preview.unchangedCount} already up to date</li>
            <li data-testid="reset-restore-count-conflicts">
              {countOf(preview.conflictCount, "was", "were")} saved again since the reset
            </li>
          </ul>
          {preview.conflictCount > 0 && (
            <ConflictChoice
              count={preview.conflictCount}
              names={preview.conflicts.map(vaultConflictName)}
              value={strategy}
              onChange={setStrategy}
              subject="credentials"
              testIdBase="reset-restore-conflicts"
            />
          )}
        </div>
      )}
      {error && (
        <InlineStatus kind="error" role="alert" message={error} testId="reset-restore-error" />
      )}
    </Modal>
  );
}

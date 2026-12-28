import { useState, useEffect, useCallback } from "react";
import { save } from "@/services/nativeDialog";
import {
  exportBackup,
  isVaultError,
  listBackupSections,
  localOpenFolder,
  saveBackupFile,
  unlockCredentialStore,
} from "@/services/api";
import { useAppStore } from "@/store/appStore";
import type { BackupExportResult, BackupSectionInfo } from "@/types/backup";
import type { CredentialStorageMode, OsAuthInfo } from "@/types/credential";
import { useOsAuthInfo } from "@/hooks/useOsAuthInfo";
import { Callout, Modal, Button, Checkbox, toast, SecretField, Tooltip } from "@/components/ui";
import type { ToastOptions } from "@/components/ui";
import { MIN_EXPORT_PASSPHRASE_LENGTH } from "@/utils/passphraseStrength";
import { NewSecretFields } from "@/components/CredentialStorage/NewSecretFields";
import { errorMessage } from "@/utils/errorMessage";
import { getBasename, parentDir } from "@/utils/paths";
import { fileManagerActionLabel } from "@/utils/platform";
import { BACKUP_STORAGE_OFF_TEXT } from "@/utils/credentialStorageCopy";
import { keychainExportReason } from "./keychainExport";
import {
  BACKUP_EXPORT_STEP_NAMES,
  backupExportSteps,
  backupSavedMessage,
  emptySectionsLine,
  midSentence,
  plainBackupBlockedReason,
  validateBackupExport,
  validateChooseStep,
  validatePassphraseStep,
  type BackupExportStep,
  type ExportForm,
} from "./backupExportForm";
import { BACKUP_CANCELED_TEXT, BackupExportStatus, isSystemAuthError } from "./BackupExportStatus";
import {
  BACKUP_DIALOG_COPY,
  defaultBackupFileName,
  type BackupDialogPurpose,
} from "./backupDialogPurpose";
import "./CredentialVault.css";
import "./BackupRestore.css";

export {
  backupExportSteps,
  backupSavedMessage,
  emptySectionsLine,
  plainBackupBlockedReason,
  validateBackupExport,
} from "./backupExportForm";

/** A backup just written to disk: what the page that opened the dialog shows. */
export interface BackupSaved {
  /** "Backup saved to termihub-backup.json — connections and settings." */
  message: string;
  /** Full path of the written file, for the reveal action. */
  filePath: string;
  /** What was left out (e.g. a plugin over the size cap); empty when nothing. */
  warnings: string[];
}

interface BackupExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Show the saved backup in place on the page that opened the dialog (#8117):
   * the dialog closes and the page is visible, so the result goes there and no
   * toast is raised over the page. Without it, the result is a toast.
   */
  onSaved?: (saved: BackupSaved) => void;
  /**
   * Start with only these sections ticked and the credentials off, such as
   * {@link SETTINGS_ONLY_SECTIONS} for "Export settings…" (#8914). Without it,
   * everything present starts ticked.
   */
  preset?: readonly string[];
  /**
   * What the dialog is opened for (#8987): "settings" words it as "Export
   * settings", names the file `termihub-settings-<date>.json` and starts
   * without a passphrase while nothing ticked needs one. Default "backup".
   */
  purpose?: BackupDialogPurpose;
}

/** The backup section that holds the app settings (themes and shortcuts included). */
export const SETTINGS_ONLY_SECTIONS: readonly string[] = ["settings"];

/** How long an export warning stays on screen. */
const WARNING_TOAST_MS = 15_000;

/** Why the credentials cannot be included from the current store, or null. */
export function credentialsExportBlockedReason(
  mode: CredentialStorageMode,
  status: string | undefined,
  osAuth: OsAuthInfo | null
): string | null {
  if (mode === "none") return BACKUP_STORAGE_OFF_TEXT;
  if (mode === "os_keychain") return keychainExportReason(osAuth);
  if (status === "unavailable") return "No master password has been set up yet.";
  return null;
}

/** Open the folder holding a saved backup in the file manager. */
export function revealBackupFolder(filePath: string): void {
  localOpenFolder(parentDir(filePath)).catch((err: unknown) => {
    toast.failure({ title: `Couldn't open the folder`, reason: err });
  });
}

/** Toast action that reveals the folder holding the saved backup. */
function revealAction(filePath: string): NonNullable<ToastOptions["action"]> {
  return { label: fileManagerActionLabel(), onClick: () => revealBackupFolder(filePath) };
}

/**
 * Back up to one file, step by step (#5847): choose the parts, set
 * the backup passphrase that locks the whole file, and — only when credentials
 * from the master-password vault are included — enter the master password.
 * Only ciphertext of any secret ever reaches the frontend or the disk. The
 * same dialog is "Export settings…" with `purpose="settings"` (#8987).
 */
export function BackupExportDialog({
  open,
  onOpenChange,
  onSaved,
  preset,
  purpose = "backup",
}: BackupExportDialogProps) {
  const copy = BACKUP_DIALOG_COPY[purpose];
  const credentialStoreStatus = useAppStore((s) => s.credentialStoreStatus);
  const mode: CredentialStorageMode = credentialStoreStatus?.mode ?? "none";
  const status = credentialStoreStatus?.status;
  const { info: osAuth } = useOsAuthInfo();
  const credentialsBlocked = credentialsExportBlockedReason(mode, status, osAuth);

  const [sections, setSections] = useState<BackupSectionInfo[] | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [includeCredentials, setIncludeCredentials] = useState(false);
  const [plain, setPlain] = useState(copy.plainByDefault);
  const [step, setStep] = useState<BackupExportStep>("choose");
  const [masterPassword, setMasterPassword] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  /** A neutral outcome in the status line, e.g. a cancelled Save-as picker. */
  const [notice, setNotice] = useState("");
  /** The picked file, while "Back up without passwords" is on offer. */
  const [withoutPasswordsPath, setWithoutPasswordsPath] = useState<string | null>(null);

  // Reset every field (and every secret) whenever the dialog opens or closes,
  // then load the sections that exist on this machine.
  useEffect(() => {
    setSections(null);
    setSelected(new Set());
    setIncludeCredentials(false);
    setPlain(copy.plainByDefault);
    setStep("choose");
    setMasterPassword("");
    setPassphrase("");
    setConfirm("");
    setError("");
    setNotice("");
    setWithoutPasswordsPath(null);
    if (!open) return;
    let cancelled = false;
    listBackupSections()
      .then((list) => {
        if (cancelled) return;
        setSections(list);
        const ticked = list.filter((s) => s.present && (!preset || preset.includes(s.id)));
        setSelected(new Set(ticked.map((s) => s.id)));
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(`Could not read what can be backed up: ${errorMessage(err)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [open, preset, copy.plainByDefault]);

  useEffect(() => {
    setIncludeCredentials(open && credentialsBlocked === null && !preset);
  }, [open, credentialsBlocked, preset]);

  const toggleSection = useCallback((id: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  // What can only be written locked: credentials and the chosen
  // secret- or trust-bearing stores (host keys, plugins, embedded servers).
  const lockedOnly = [
    ...(includeCredentials ? ["Credentials"] : []),
    ...(sections ?? [])
      .filter((s) => s.requiresEncryption && selected.has(s.id))
      .map((s) => s.label),
  ];
  const plainBlocked = plainBackupBlockedReason(lockedOnly);
  const encrypt = !(plain && plainBlocked === null);
  const needsPassphrase = encrypt || includeCredentials;
  const needsMasterPassword = includeCredentials && mode === "master_password";
  const steps = backupExportSteps(needsMasterPassword);
  const stepIndex = Math.max(0, steps.indexOf(step));
  const isLastStep = stepIndex === steps.length - 1;
  const stepNames: Record<BackupExportStep, string> = {
    ...BACKUP_EXPORT_STEP_NAMES,
    choose: copy.chooseStepName,
    passphrase: copy.passphraseStepName,
  };

  const form: ExportForm = {
    mode,
    selected,
    includeCredentials,
    encrypt,
    masterPassword,
    passphrase,
    confirm,
  };

  /** Clear the status line: an error, its offer, or a notice. */
  const clearStatus = () => {
    setError("");
    setNotice("");
    setWithoutPasswordsPath(null);
  };

  const goTo = (next: BackupExportStep) => {
    clearStatus();
    setStep(next);
  };

  const handleNext = () => {
    const validationError =
      step === "choose" ? validateChooseStep(form) : validatePassphraseStep(form);
    if (validationError) {
      setError(validationError);
      return;
    }
    goTo(steps[stepIndex + 1]);
  };

  const finishSaved = (filePath: string, result: BackupExportResult) => {
    const labelOf = (id: string) => sections?.find((sec) => sec.id === id)?.label ?? id;
    const message = backupSavedMessage(
      getBasename(filePath),
      result.sections.map(labelOf),
      result.credentialCount,
      copy.savedNoun
    );
    if (onSaved) {
      onSaved({ message, filePath, warnings: result.warnings });
    } else if (result.warnings.length > 0) {
      // Something was left out (e.g. a plugin over the size cap): keep the
      // explanation on screen long enough to read.
      // toast-policy: no-in-place-surface — the backup is a file on disk; says what was left out
      toast.info(`${message} Some items were left out.`, {
        description: result.warnings.join("\n"),
        duration: WARNING_TOAST_MS,
        action: revealAction(filePath),
      });
    } else {
      // toast-policy: no-in-place-surface — the backup is a file on disk; offers to reveal it
      toast.success(message, { action: revealAction(filePath) });
    }
    onOpenChange(false);
  };

  /**
   * Authenticate, build and write the backup to a location already picked
   * (#8703): the system-auth sheet and the master password only come after the
   * Save-as picker, so cancelling the picker never wastes an authentication.
   */
  const writeBackup = async (filePath: string, withCredentials: boolean) => {
    const withMaster = withCredentials && mode === "master_password";
    try {
      // The master password typed in the last step unlocks a locked store:
      // asked once, never a second time in the Unlock dialog (#8703).
      if (withMaster && status === "locked") await unlockCredentialStore(masterPassword);
      const result = await exportBackup(
        { sections: [...selected], includeCredentials: withCredentials, encrypt },
        needsPassphrase ? passphrase : null,
        withMaster ? masterPassword : null
      );
      // Atomic and read back before it counts as saved (#7671): a failure
      // lands in the dialog's error line, and the old file stays intact.
      await saveBackupFile(filePath, result.json);
      finishSaved(filePath, result);
    } catch (err) {
      setError(isVaultError(err) ? err.message : errorMessage(err));
      // A cancelled or failed system authentication offers to go on without
      // the saved passwords, to the location already picked (#8703).
      if (withCredentials && isVaultError(err) && isSystemAuthError(err)) {
        setWithoutPasswordsPath(filePath);
      }
      throw err;
    }
  };

  const handleExport = async () => {
    const validationError = validateBackupExport(form);
    if (validationError) {
      setError(validationError);
      throw new Error(validationError);
    }
    clearStatus();
    const filePath = await save({
      defaultPath: defaultBackupFileName(purpose),
      filters: [{ name: copy.fileFilterName, extensions: ["json"] }],
    });
    if (!filePath) {
      // The dialog is still open: the outcome goes in its status line (#8117).
      setNotice(BACKUP_CANCELED_TEXT);
      return;
    }
    await writeBackup(filePath, includeCredentials);
  };

  /** "Back up without passwords": untick Credentials and save to the same file. */
  const handleWithoutPasswords = async () => {
    const filePath = withoutPasswordsPath;
    if (!filePath) return;
    setIncludeCredentials(false);
    clearStatus();
    await writeBackup(filePath, false);
  };

  // Connections first, then Credentials (security-relevant, so never below the
  // fold), then the other sections that hold something; empty ones collapse
  // into one line (#5613, #5847).
  const present = sections?.filter((sec) => sec.present) ?? [];
  const firstSections = present.filter((sec) => sec.id === "connections");
  const otherSections = present.filter((sec) => sec.id !== "connections");
  const emptySections = sections?.filter((sec) => !sec.present) ?? [];

  const renderSection = (sec: BackupSectionInfo) => (
    <li key={sec.id} className="backup-restore__row">
      <Checkbox
        id={`backup-export-${sec.id}`}
        checked={selected.has(sec.id)}
        onCheckedChange={(checked) => toggleSection(sec.id, checked)}
        data-testid={`backup-export-section-${sec.id}`}
      />
      <label htmlFor={`backup-export-${sec.id}`} className="backup-restore__label">
        <span className="backup-restore__name">{sec.label}</span>
        <span className="backup-restore__detail">{sec.description}</span>
      </label>
    </li>
  );

  const credentialsDetail =
    credentialsBlocked ??
    (mode === "os_keychain" && osAuth
      ? `Saved passwords and key passphrases. You'll confirm with ${osAuth.exportReauth.methodLabel}.`
      : mode === "master_password"
        ? "Saved passwords and key passphrases. You'll enter your master password in the last step."
        : "Saved passwords and key passphrases.");

  const chooseStep = (
    <>
      <ul className="backup-restore__list" data-testid="backup-export-sections">
        {firstSections.map(renderSection)}
        <li className="backup-restore__row" data-testid="backup-export-credentials-row">
          <Checkbox
            id="backup-export-credentials"
            checked={includeCredentials}
            onCheckedChange={setIncludeCredentials}
            disabled={credentialsBlocked !== null}
            aria-describedby={credentialsBlocked ? "backup-export-credentials-detail" : undefined}
            data-testid="backup-export-credentials"
          />
          <label
            htmlFor="backup-export-credentials"
            className="backup-restore__label"
            data-disabled={credentialsBlocked !== null || undefined}
          >
            <span className="backup-restore__name">Credentials</span>
            <span
              id="backup-export-credentials-detail"
              className="backup-restore__detail"
              data-testid="backup-export-credentials-detail"
            >
              {credentialsDetail}
            </span>
          </label>
        </li>
        {otherSections.map(renderSection)}
      </ul>
      {emptySections.length > 0 && (
        <Tooltip
          content={`Nothing saved yet: ${emptySections.map((sec) => midSentence(sec.label)).join(", ")}`}
        >
          <p
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- focusable so a keyboard user can open its tooltip (WCAG 1.4.13); the tooltip becomes its description
            tabIndex={0}
            className="backup-restore__detail backup-restore__folded"
            data-testid="backup-export-empty-sections"
          >
            {emptySectionsLine(emptySections.length)}
          </p>
        </Tooltip>
      )}
    </>
  );

  const passphraseStep = (
    <>
      {encrypt ? (
        <p className="credential-vault__note" data-testid="backup-export-rule">
          {copy.lockedRule}
        </p>
      ) : (
        <Callout tone="warning" data-testid="backup-export-plain-warning">
          {copy.plainWarning}
        </Callout>
      )}
      {encrypt && (
        <>
          <NewSecretFields
            secret={passphrase}
            confirm={confirm}
            onSecretChange={setPassphrase}
            onConfirmChange={setConfirm}
            kind="passphrase"
            noun="backup passphrase"
            min={MIN_EXPORT_PASSPHRASE_LENGTH}
            strength
            autoFocus
            testIdPrefix="backup-export-passphrase"
            inputTestId="backup-export-passphrase"
            confirmTestId="backup-export-confirm"
            fieldTestId="backup-export-passphrase-field"
            confirmFieldTestId="backup-export-confirm-field"
            labelTestId="backup-export-passphrase-label"
            confirmLabelTestId="backup-export-confirm-label"
            strengthTestId="backup-export-strength"
            mismatchTestId="backup-export-mismatch"
          />
        </>
      )}
      <div className="backup-restore__row">
        <Checkbox
          id="backup-export-plain"
          checked={!encrypt}
          onCheckedChange={setPlain}
          disabled={plainBlocked !== null}
          aria-describedby={plainBlocked ? "backup-export-plain-detail" : undefined}
          data-testid="backup-export-plain"
        />
        <label
          htmlFor="backup-export-plain"
          className="backup-restore__label"
          data-disabled={plainBlocked !== null || undefined}
        >
          <span className="backup-restore__name">Save without a passphrase</span>
          {plainBlocked && (
            <span
              id="backup-export-plain-detail"
              className="backup-restore__detail"
              data-testid="backup-export-plain-detail"
            >
              {plainBlocked}
            </span>
          )}
        </label>
      </div>
    </>
  );

  const masterPasswordStep = (
    <>
      <p className="credential-vault__note" data-testid="backup-export-master-purpose">
        Your saved credentials are locked with your master password. Enter it so termiHub can copy
        them into the backup. The file itself stays locked with the backup passphrase.
      </p>
      <SecretField
        label="Master password"
        labelTestId="backup-export-master-password-label"
        fieldTestId="backup-export-master-password-field"
        id="backup-export-master-password"
        value={masterPassword}
        onChange={(e) => setMasterPassword(e.target.value)}
        autoFocus
        data-testid="backup-export-master-password"
      />
    </>
  );

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={<span data-testid="backup-export-title">{copy.exportTitle}</span>}
      footer={
        <>
          {stepIndex === 0 ? (
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
          ) : (
            <Button
              variant="secondary"
              onClick={() => goTo(steps[stepIndex - 1])}
              data-testid="backup-export-back"
            >
              Back
            </Button>
          )}
          {isLastStep ? (
            <Button
              key="save"
              type="submit"
              form="backup-export-form"
              variant="primary"
              onClick={handleExport}
              errorToast={false}
              pendingLabel={copy.savePendingLabel}
              disabled={sections === null}
              data-testid="backup-export-submit"
            >
              {copy.saveLabel}
            </Button>
          ) : (
            <Button
              key="next"
              type="submit"
              form="backup-export-form"
              variant="primary"
              onClick={handleNext}
              disabled={sections === null}
              data-testid="backup-export-next"
            >
              Next
            </Button>
          )}
        </>
      }
    >
      <form id="backup-export-form" className="credential-vault__form">
        <p className="backup-export__step" data-testid="backup-export-step">
          {`Step ${stepIndex + 1} of ${steps.length} · ${stepNames[steps[stepIndex]]}`}
        </p>
        {step === "choose" && chooseStep}
        {step === "passphrase" && passphraseStep}
        {step === "masterPassword" && masterPasswordStep}
        <BackupExportStatus
          error={error}
          notice={notice}
          onWithoutPasswords={withoutPasswordsPath ? handleWithoutPasswords : undefined}
        />
      </form>
    </Modal>
  );
}

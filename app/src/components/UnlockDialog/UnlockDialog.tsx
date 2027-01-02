import { t, tf } from "@/i18n/catalog";
import { useState, useCallback, useEffect, useId, useRef } from "react";
import { Fingerprint } from "lucide-react";
import {
  unlockCredentialStore,
  unlockCredentialStoreBiometric,
  resetCredentialStore,
  isBiometricUnlockError,
  isWrongMasterPasswordError,
} from "@/services/api";
import { openPasswordsSettings } from "@/utils/credentialSaveFailure";
import { useOsAuthInfo } from "@/hooks/useOsAuthInfo";
import {
  BreakableToken,
  Button,
  ConfirmDialog,
  Modal,
  OffReasonNote,
  SecretField,
  toast,
} from "@/components/ui";
import { frontendLog } from "@/utils/frontendLog";
import { useToastAfterClose } from "@/hooks/useToastAfterClose";
import "./UnlockDialog.css";
import { errorMessage } from "@/utils/errorMessage";
import { isImeComposing } from "@/utils/imeComposition";
import type { CredentialLockReason, UnlockWaiter } from "@/store/slices/credentialStoreSlice";
import { autoLockDurationText } from "@/utils/credentialStorageCopy";
import { unlockWaitingText } from "./unlockWaitingText";

import { ICON_SIZE } from "@/components/ui/iconSize";
interface UnlockDialogProps {
  open: boolean;
  /** Closing the dialog any other way than unlocking cancels the request. */
  onOpenChange: (open: boolean) => void;
  /**
   * Offer "Type password instead" (#5188, #5838) beside Cancel: a connect is
   * waiting that can go on by prompting for its secret, with the store left
   * locked.
   */
  connectFallback?: boolean;
  /** "Type password instead" was chosen (only with `connectFallback`). */
  onConnectWithoutSaved?: () => void;
  /**
   * The connects waiting on the unlock (#5684): the dialog names the first
   * and counts the rest. Empty or omitted for a plain (status-bar) unlock.
   */
  waiting?: readonly UnlockWaiter[];
  /**
   * Why the store last locked (#10128). After an idle lock the dialog leads
   * with "Saved passwords locked after 15 minutes without use.", so it is
   * clear why it came back.
   */
  lockReason?: CredentialLockReason | null;
  /** The auto-lock timeout in minutes, for the idle-lock line. */
  autoLockMinutes?: number;
}

/** Id of the unlock error line, referenced by the password field (#5629). */
const UNLOCK_ERROR_ID = "unlock-dialog-password-error";

/** Id of the master-password input, focused after a biometric attempt fails (#8649). */
const PASSWORD_INPUT_ID = "unlock-dialog-password";

/**
 * Move focus to the master-password field (#8649). Called after a biometric
 * attempt that did not unlock, so the user can type at once; the error stays
 * on the field (role="alert", linked by aria-describedby), so it is announced.
 */
function focusPasswordField(): void {
  document.getElementById(PASSWORD_INPUT_ID)?.focus();
}

const NO_WAITERS: readonly UnlockWaiter[] = [];

/**
 * The unlock dialog's "go on without the vault" action (#5838): short, and
 * secondary beside Cancel, so it never competes with Unlock.
 */
const TYPE_PASSWORD_INSTEAD_LABEL = "Type password instead";

/** Why Unlock is off while the master password field is empty (#9319). */
const UNLOCK_OFF_REASON = "Enter your master password to unlock.";

/** Whether the backend's unlock error (see `UnlockCredentialStoreError`) sets `flag`. */
function hasStoreErrorFlag(err: unknown, flag: "corrupted" | "unreadable"): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    flag in err &&
    (err as Record<string, unknown>)[flag] === true
  );
}

/** Where a reset keeps the old vault (#7669), as named before the reset. */
const RESET_BACKUP_NAME = "credentials.enc.reset-…";

/** The message after a reset, naming the kept backup when there was one. */
function resetDoneMessage(backupPath: string | null): string {
  return backupPath
    ? tf("savedPasswords.reset.doneKept", { path: backupPath })
    : t("savedPasswords.reset.done");
}

/**
 * Dialog shown on app startup when the credential store is locked.
 * Prompts the user for their master password to unlock saved credentials.
 *
 * If the credentials file is corrupt (#1144) the dialog surfaces a
 * "reset store" affordance instead of an endless "wrong password" loop. A file
 * that merely could not be read (permission denied, held open by antivirus or
 * sync software) is not corrupt (#7669): the dialog says why, keeps the typed
 * password and offers "Try again", and nothing is reset. A reset never deletes
 * the old file: it is kept as a timestamped backup next to it, which the
 * confirm and the result message name. The corrupt file's Reset asks the same
 * confirm as "Forgot master password?": one guarded reset, never one click.
 *
 * A user who simply *forgot* their master password is offered the same recovery
 * without needing the file to be corrupt (#1360): the always-present "Forgot
 * password?" affordance opens a destructive, clearly-worded confirm before
 * wiping the store, so a forgotten password is a guarded reset rather than a
 * dead-end.
 *
 * When biometric unlock is turned on the dialog offers it first:
 * the Touch ID / Windows Hello prompt opens automatically once per opening,
 * and the master password field stays available as the fallback (cancelling
 * the OS prompt, or choosing "Use Master Password" in it, lands there).
 *
 * After an idle auto-lock the dialog leads with why it is back (#10128):
 * "Saved passwords locked after 15 minutes without use."
 *
 * A connect waiting on the dialog is named in it (#5684) — "Unlock to connect
 * to prod-db (SSH) with its saved password." — so the dialog says why it is up.
 *
 * A connect waiting on the dialog can go on without the vault (#5188):
 * "Type password instead" (#5838) leaves the store locked and lets that
 * connect ask for its password. Cancel (always shown, #5838), Escape and ×
 * cancel the connect instead. The guarded "Forgot master password?" link sits
 * under the actions, away from the error line, so it is never the next thing
 * after a wrong password; its own confirm says it deletes every saved password.
 */
export function UnlockDialog({
  open,
  onOpenChange,
  connectFallback = false,
  onConnectWithoutSaved,
  waiting = NO_WAITERS,
  lockReason = null,
  autoLockMinutes = 0,
}: UnlockDialogProps) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [corrupt, setCorrupt] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [biometricPending, setBiometricPending] = useState(false);
  const autoAttempted = useRef(false);
  // A result raised while the dialog is open lands in its status line and
  // vanishes with it (#5830), so it is raised once the dialog closed (#6718).
  const afterClose = useToastAfterClose(open);
  const { info: osAuth, refresh: refreshOsAuth } = useOsAuthInfo();
  const biometric = osAuth?.biometricUnlock;
  const biometricAvailable = Boolean(biometric?.supported && biometric.enabled);
  const biometricLabel = biometric?.methodLabel ?? "biometrics";
  const waitingText = unlockWaitingText(waiting);
  const lockedIdleText =
    lockReason === "idle" && autoLockMinutes > 0
      ? tf("savedPasswords.unlock.lockedIdle", {
          duration: autoLockDurationText(autoLockMinutes),
        })
      : null;

  // Reset state when dialog opens
  useEffect(() => {
    if (open) {
      setPassword("");
      setError("");
      setCorrupt(false);
      setUnreadable(false);
      setLoading(false);
      setResetting(false);
      setConfirmReset(false);
      setBiometricPending(false);
    }
    autoAttempted.current = false;
  }, [open]);

  const handleBiometricUnlock = useCallback(async () => {
    if (biometricPending) return;
    setBiometricPending(true);
    setError("");
    try {
      await unlockCredentialStoreBiometric();
      onOpenChange(false);
    } catch (err) {
      if (isBiometricUnlockError(err)) {
        if (err.kind === "cancelled") {
          // The user chose the master password (or dismissed the prompt).
          setError("");
        } else if (err.kind === "storeCorrupted") {
          setCorrupt(true);
          setError(err.message);
        } else {
          frontendLog("credential", `Biometric unlock failed (${err.kind})`);
          setError(err.message);
        }
        if (err.kind === "invalidated" || err.kind === "notEnabled") void refreshOsAuth();
      } else {
        setError(errorMessage(err));
      }
      // Every attempt that did not unlock lands in the password field (#8649):
      // the biometric button is disabled while the OS prompt runs, so focus
      // would otherwise drop out of the dialog.
      focusPasswordField();
    } finally {
      setBiometricPending(false);
    }
  }, [biometricPending, onOpenChange, refreshOsAuth]);

  // Offer biometrics first: prompt automatically once per opening.
  useEffect(() => {
    if (open && biometricAvailable && !autoAttempted.current) {
      autoAttempted.current = true;
      void handleBiometricUnlock();
    }
  }, [open, biometricAvailable, handleBiometricUnlock]);

  /** Try the typed password. Resolves `true` once unlocked, `false` on any failure. */
  const attemptUnlock = useCallback(async (): Promise<boolean> => {
    if (!password || loading) return false;
    setLoading(true);
    setError("");
    try {
      await unlockCredentialStore(password);
      onOpenChange(false);
      return true;
    } catch (err) {
      if (hasStoreErrorFlag(err, "unreadable")) {
        // The file may be intact (#7669): keep the password so the retry is
        // one click, and never offer the reset for it.
        const reason = errorMessage(err);
        frontendLog("credential", `Unlock failed: credentials file unreadable: ${reason}`);
        setUnreadable(true);
        setError(`${reason}. The file was not changed. Try again.`);
        return false;
      }
      setUnreadable(false);
      if (hasStoreErrorFlag(err, "corrupted")) {
        frontendLog("credential", "Unlock failed: credentials file is corrupt");
        setCorrupt(true);
        setError(t("savedPasswords.unlock.corrupted"));
      } else if (isWrongMasterPasswordError(err)) {
        setError(t("savedPasswords.wrongMasterPassword"));
      } else {
        setError(errorMessage(err));
      }
      setPassword("");
      return false;
    } finally {
      setLoading(false);
    }
  }, [password, loading, onOpenChange]);

  /**
   * The Unlock button's async click. A failed attempt rejects, so the Button
   * returns to idle instead of flashing its green success state (#5629); the
   * inline field error is the feedback, so no toast either.
   */
  const handleUnlockClick = useCallback(async () => {
    if (!(await attemptUnlock())) throw new Error("unlock failed");
  }, [attemptUnlock]);

  const handleReset = useCallback(async () => {
    if (resetting) return;
    setResetting(true);
    try {
      const { backupPath } = await resetCredentialStore();
      setConfirmReset(false);
      // The next step is one press away (#9017): the toast opens Settings ▸
      // Passwords on the new master-password setup.
      afterClose(() =>
        // toast-policy: explains-outcome — names the kept backup and offers the next step
        toast.success(resetDoneMessage(backupPath), {
          action: {
            label: t("savedPasswords.reset.setUpAction"),
            onClick: openPasswordsSettings,
            testId: "unlock-dialog-reset-set-up",
          },
        })
      );
      // A waiting connect goes on with a typed password instead of being
      // canceled (#9017); there is nothing left to unlock.
      if (connectFallback && onConnectWithoutSaved) onConnectWithoutSaved();
      else onOpenChange(false);
    } catch (err) {
      const message = errorMessage(err);
      frontendLog("credential", `Failed to reset credential store: ${message}`);
      toast.failure({ title: t("savedPasswords.reset.failed"), reason: message });
    } finally {
      setResetting(false);
    }
  }, [resetting, onOpenChange, afterClose, connectFallback, onConnectWithoutSaved]);

  const handleCancel = useCallback(() => {
    onOpenChange(false);
  }, [onOpenChange]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === "Enter") void attemptUnlock();
    },
    [attemptUnlock]
  );

  // Off with a reason while the field is empty (#9319), said in the footer.
  const unlockReasonId = useId();
  const unlockOffReason = !corrupt && !password ? UNLOCK_OFF_REASON : null;

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      dismissTransientToasts
      title={t("savedPasswords.unlock.title")}
      footer={
        <div className="unlock-dialog__footer" data-testid="unlock-dialog-footer">
          <div className="unlock-dialog__actions">
            <OffReasonNote
              reasons={[
                unlockOffReason && {
                  id: unlockReasonId,
                  text: unlockOffReason,
                  testId: "unlock-dialog-unlock-reason",
                },
              ]}
            />
            {/* Always a Cancel (#5838): it stops the waiting connect, if any. */}
            <Button variant="secondary" onClick={handleCancel} data-testid="unlock-dialog-cancel">
              Cancel
            </Button>
            {connectFallback && onConnectWithoutSaved && (
              <Button
                variant="secondary"
                onClick={onConnectWithoutSaved}
                data-testid="unlock-dialog-connect-without-saved"
              >
                {TYPE_PASSWORD_INSTEAD_LABEL}
              </Button>
            )}
            {corrupt ? (
              <Button
                variant="danger"
                onClick={() => setConfirmReset(true)}
                disabled={resetting}
                data-testid="unlock-dialog-reset"
              >
                {resetting ? t("savedPasswords.reset.pending") : t("savedPasswords.reset.action")}
              </Button>
            ) : (
              <Button
                variant="primary"
                onClick={handleUnlockClick}
                errorToast={false}
                disabled={loading}
                disabledReasonId={unlockOffReason ? unlockReasonId : undefined}
                data-testid="unlock-dialog-unlock"
              >
                {unreadable ? "Try again" : "Unlock"}
              </Button>
            )}
          </div>
          {/* Tertiary, under the actions (#5188): never right below the error. */}
          {!corrupt && (
            <div className="unlock-dialog__forgot-row">
              <Button
                variant="link"
                size="sm"
                onClick={() => setConfirmReset(true)}
                data-testid="unlock-dialog-forgot"
              >
                Forgot master password?
              </Button>
            </div>
          )}
        </div>
      }
    >
      {/* One spacing container (#4710): the description, the optional biometric
          row, the password field and the error are separate blocks separated by the stack gap, so the input's focus ring never
          overlaps the wrapped description text above it. */}
      <div className="unlock-dialog__body" data-testid="unlock-dialog-body">
        {lockedIdleText && (
          <p className="unlock-dialog__lock-reason" data-testid="unlock-dialog-lock-reason">
            {lockedIdleText}
          </p>
        )}
        <p className="unlock-dialog__description" data-testid="unlock-dialog-description">
          {t("savedPasswords.unlock.description")}
        </p>
        {waitingText && (
          <p className="unlock-dialog__waiting" data-testid="unlock-dialog-waiting">
            <BreakableToken text={waitingText} />
          </p>
        )}
        {biometricAvailable && !corrupt && (
          <div className="unlock-dialog__biometric-row">
            <Button
              variant="secondary"
              icon={<Fingerprint size={ICON_SIZE.sm} />}
              onClick={() => void handleBiometricUnlock()}
              disabled={biometricPending}
              data-testid="unlock-dialog-biometric"
            >
              {biometricPending
                ? `Waiting for ${biometricLabel}…`
                : `Unlock with ${biometricLabel}`}
            </Button>
            <span className="unlock-dialog__biometric-or">or enter your master password</span>
          </div>
        )}
        <SecretField
          label="Master password"
          id={PASSWORD_INPUT_ID}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={handleKeyDown}
          autoFocus={!biometricAvailable}
          error={error || undefined}
          errorId={UNLOCK_ERROR_ID}
          errorTestId="unlock-dialog-error"
          data-testid="unlock-dialog-input"
          fieldTestId="unlock-dialog-field"
        />
      </div>
      <ConfirmDialog
        open={confirmReset}
        title={t("savedPasswords.reset.confirmTitle")}
        message={
          <p className="unlock-dialog__description">
            Starting over <strong>removes all saved passwords and passphrases</strong> from
            termiHub. You&apos;ll set a new master password and type each password again the next
            time you connect. The old encrypted file is kept next to it as{" "}
            <BreakableToken text={RESET_BACKUP_NAME} />: if you remember the old master password
            later, restore those passwords in Settings ▸ Passwords. Passwords you save in the
            meantime are kept.
          </p>
        }
        confirmLabel={resetting ? t("savedPasswords.reset.pending") : "Remove all saved passwords"}
        cancelLabel="Keep saved passwords"
        confirmVariant="danger"
        onConfirm={handleReset}
        onCancel={() => setConfirmReset(false)}
        data-testid="unlock-dialog-reset-confirm"
      />
    </Modal>
  );
}

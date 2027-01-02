import { t } from "@/i18n/catalog";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useAppStore } from "@/store/appStore";
import type { CredentialStorageMode } from "@/types/credential";
import { markCredentialStorageChosen, switchCredentialStore } from "@/services/api";
import { Button, InlineStatus, Modal, RadioGroup } from "@/components/ui";
import { errorMessage } from "@/utils/errorMessage";
import { validateNewMasterPassword } from "@/utils/masterPasswordValidation";
import {
  CREDENTIAL_STORAGE_CHANGE_LATER_TEXT,
  CREDENTIAL_STORAGE_CHOOSER_TITLE,
  CREDENTIAL_STORAGE_DISMISS_SAVE_LABEL,
  masterPasswordAskText,
  recommendedCredentialStorageMode,
  systemStoreUnreachableText,
} from "@/utils/credentialStorageCopy";
import { useAutoLockMinutes } from "@/hooks/useAutoLockMinutes";
import { MasterPasswordSetupFields } from "./MasterPasswordSetupFields";
import { credentialStorageRadioOptions } from "./credentialStorageOptions";
import "./CredentialStorageChooser.css";

type Step = "choose" | "master_password";

/**
 * The one-time "Where should termiHub keep passwords?" chooser (#5187), shown
 * the first time a secret is about to be saved while no storage choice exists.
 *
 * - The system store (pre-selected on an installed copy) switches the store
 *   and settles. On a portable copy Master password is pre-selected and
 *   badged instead, and the system store's card says it stays on this
 *   computer (#7200): a portable user's passwords must travel with the stick.
 * - When the backend found the system store unreachable (Linux without a
 *   Secret Service, #9477), Master password is pre-selected and badged
 *   instead, and the system store's card says why in the same note slot. The
 *   card stays selectable, but Continue on it re-checks and, still
 *   unreachable, fails inline with that sentence and keeps the chooser open.
 * - Master Password first routes through the master-password setup (the same
 *   fields Settings ▸ Passwords uses); the vault is created on confirm.
 * - "Don't save passwords" records the choice and keeps storage off.
 * - Cancel / Escape / × settle `"canceled"`: nothing is chosen, nothing is
 *   saved, and the next save asks again. Opened by ticking a save control
 *   (purpose `"save"`), the dismiss action says so — "Don't save this
 *   password" — and the control's tick stays off (#5825).
 * - Focus opens on the selected option, never the × (#5550); Enter on an
 *   option or a password field presses the primary action.
 * - Create vault stays disabled until the master password is valid and
 *   confirmed; a live checklist under the fields says what is missing
 *   (#5825). Back leads the footer at its left edge as a ghost button, on one
 *   row with the dismiss and primary actions (#9049).
 * - A settled choice shows no toast (#5825, toast policy #5859): the save
 *   control that asked names the chosen store in place.
 *
 * Nothing is written to any store here — the chooser only sets the store up.
 * The waiting save flow writes the secret afterwards through its usual path,
 * so a secret never lands in a store the user did not confirm.
 */
export function CredentialStorageChooser() {
  const open = useAppStore((s) => s.storageChooserOpen);
  const resolveStorageChoice = useAppStore((s) => s.resolveStorageChoice);
  const loadCredentialStoreStatus = useAppStore((s) => s.loadCredentialStoreStatus);
  const setCredentialStoreStatus = useAppStore((s) => s.setCredentialStoreStatus);
  const purpose = useAppStore((s) => s.storageChooserPurpose);
  const portable = useAppStore((s) => s.isPortableMode);
  const autoLockMinutes = useAutoLockMinutes();
  const systemStoreReachable = useAppStore((s) => s.credentialStoreStatus?.systemStoreReachable);
  const defaultChoice = recommendedCredentialStorageMode(portable, systemStoreReachable);

  // `null` until the user picks: the pre-selection then follows the
  // recommendation, also when the status refresh on open changes it.
  const [picked, setPicked] = useState<CredentialStorageMode | null>(null);
  const choice = picked ?? defaultChoice;
  const [step, setStep] = useState<Step>("choose");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [shownOpen, setShownOpen] = useState(open);
  const primaryRef = useRef<HTMLButtonElement>(null);
  // Each step's body sizes to its own content (#5630): carrying the choose
  // step's taller height over left an empty band above the vault footer.

  // Reset whenever the chooser opens, during render so a stale choice or a
  // typed master password never shows for a frame.
  if (open !== shownOpen) {
    setShownOpen(open);
    if (open) {
      setPicked(null);
      setStep("choose");
      setPassword("");
      setConfirm("");
      setError("");
    }
  }

  // Re-read the status on open, so the recommendation follows whether the
  // system store can be reached now, not at startup (#9477).
  useEffect(() => {
    if (open) void loadCredentialStoreStatus();
  }, [open, loadCredentialStoreStatus]);

  const cancel = useCallback(() => resolveStorageChoice("canceled"), [resolveStorageChoice]);

  // Moving on to the vault step is synchronous on purpose: an async click
  // that resolves would flash the Button's green success state, which then
  // lingered on "Create vault" and on "Continue" after Back (#5551).
  const goToVaultStep = useCallback(() => {
    setError("");
    setStep("master_password");
  }, []);

  const handleContinue = useCallback(async () => {
    setError("");
    try {
      if (choice === "os_keychain" && systemStoreReachable === false) {
        // The keyring may have started since; only a fresh probe may say so.
        await loadCredentialStoreStatus();
        const fresh = useAppStore.getState().credentialStoreStatus?.systemStoreReachable;
        if (fresh === false) throw new Error(systemStoreUnreachableText());
      }
      if (choice === "none") {
        setCredentialStoreStatus(await markCredentialStorageChosen());
      } else {
        let masterPassword: string | undefined;
        if (choice === "master_password") {
          const invalid = validateNewMasterPassword(password, confirm);
          if (invalid) throw new Error(invalid);
          masterPassword = password;
        }
        const result = await switchCredentialStore(choice, masterPassword);
        if (result.rolledBack || result.status === "failed") {
          throw new Error(result.warnings[0] ?? t("savedPasswords.setupFailed"));
        }
        await loadCredentialStoreStatus();
      }
      resolveStorageChoice(choice);
    } catch (err) {
      setError(errorMessage(err));
      // Keep the async Button in its error path; the inline error is the feedback.
      throw err;
    }
  }, [
    choice,
    systemStoreReachable,
    password,
    confirm,
    loadCredentialStoreStatus,
    setCredentialStoreStatus,
    resolveStorageChoice,
  ]);

  const settingUpVault = step === "master_password";
  const savePurpose = purpose === "save";
  const dismissLabel = savePurpose ? CREDENTIAL_STORAGE_DISMISS_SAVE_LABEL : "Cancel";
  const advancesToVaultStep = choice === "master_password" && !settingUpVault;
  // Create vault cannot succeed before both fields are valid and match, so it
  // says so by being disabled; the live hint and mismatch line say why (#5630).
  const vaultInvalid = settingUpVault && validateNewMasterPassword(password, confirm) !== null;

  // Radix radios swallow Enter (WAI-ARIA; they preventDefault it), and a lone
  // text field has no form to submit, so Enter there would do nothing. Route it to the primary action;
  // buttons keep their own Enter (Cancel must stay Cancel).
  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter") return;
    const target = e.target as HTMLElement;
    const isRadio = target.getAttribute("role") === "radio";
    const isTextField = target instanceof HTMLInputElement;
    if (!isRadio && !isTextField) return;
    e.preventDefault();
    primaryRef.current?.click();
  }, []);

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) cancel();
      }}
      title={settingUpVault ? "Set a master password" : CREDENTIAL_STORAGE_CHOOSER_TITLE}
      // Back, "Not for this connection" and "Set master password" overflow the
      // default width by a pixel and wrapped Back onto a row of its own; the wide
      // dialog keeps the footer on one row (#9049, as #6547 did for four actions).
      size={savePurpose ? "lg" : undefined}
      data-testid="credential-storage-chooser"
      onKeyDown={handleKeyDown}
      footer={
        <>
          {settingUpVault && (
            <Button
              variant="ghost"
              className="ui-modal__foot-lead"
              onClick={() => {
                setError("");
                setStep("choose");
              }}
              data-testid="credential-storage-chooser-back"
            >
              Back
            </Button>
          )}
          <Button
            variant="secondary"
            onClick={cancel}
            data-testid="credential-storage-chooser-cancel"
          >
            {dismissLabel}
          </Button>
          <Button
            // A fresh Button per step, so no async state carries across (#5551).
            key={step}
            ref={primaryRef}
            variant="primary"
            onClick={advancesToVaultStep ? goToVaultStep : handleContinue}
            disabled={vaultInvalid}
            errorToast={false}
            pendingLabel="Setting up…"
            data-testid="credential-storage-chooser-continue"
          >
            {settingUpVault ? t("savedPasswords.masterPassword.create") : "Continue"}
          </Button>
        </>
      }
    >
      <div className="credential-storage-chooser" data-testid="credential-storage-chooser-body">
        {settingUpVault ? (
          <>
            <p className="credential-storage-chooser__text">
              Choose a strong password to encrypt your saved passwords.{" "}
              {masterPasswordAskText(autoLockMinutes)}
            </p>
            <div
              className="credential-storage-chooser__setup"
              data-testid="credential-storage-chooser-master-password-setup"
            >
              <MasterPasswordSetupFields
                password={password}
                confirm={confirm}
                onPasswordChange={setPassword}
                onConfirmChange={setConfirm}
                error={error}
                inputClassName="ui-input credential-storage-chooser__input"
                testIdPrefix="credential-storage-chooser-master-password"
                checklist
              />
            </div>
          </>
        ) : (
          <>
            <p className="credential-storage-chooser__text">
              termiHub can save passwords and passphrases so you don&apos;t have to type them each
              time.
            </p>
            <RadioGroup
              variant="cards"
              value={choice}
              onValueChange={(v) => {
                setError("");
                setPicked(v as CredentialStorageMode);
              }}
              aria-label="Where to keep passwords"
              data-testid="credential-storage-chooser-options"
              options={credentialStorageRadioOptions(
                (mode) => `credential-storage-chooser-option-${mode}`,
                portable,
                systemStoreReachable
              )}
            />
            {error && (
              <InlineStatus
                kind="error"
                role="alert"
                message={error}
                testId="credential-storage-chooser-error"
              />
            )}
            <p
              className="credential-storage-chooser__hint"
              data-testid="credential-storage-chooser-change-later"
            >
              {CREDENTIAL_STORAGE_CHANGE_LATER_TEXT}
            </p>
          </>
        )}
      </div>
    </Modal>
  );
}

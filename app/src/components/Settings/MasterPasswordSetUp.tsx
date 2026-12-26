import { useCallback, useState } from "react";
import { useAppStore } from "@/store/appStore";
import { setUpMasterPassword } from "@/services/api";
import { Button } from "@/components/ui";
import { MasterPasswordSetupFields } from "@/components/CredentialStorage/MasterPasswordSetupFields";
import { validateNewMasterPassword } from "@/utils/masterPasswordValidation";
import { errorMessage } from "@/utils/errorMessage";
import { t } from "@/i18n/catalog";

/**
 * Settings ▸ Passwords right after "Remove saved passwords" (#9017): the
 * master-password mode has no file yet, so the section offers the one next
 * step, setting a new master password. Before this the page showed the
 * unlocked options of a store that did not exist, and nothing could set it up.
 *
 * The new store starts empty and unlocked. Passwords from before the reset
 * can then be restored with "Restore passwords from before the reset…".
 */
export function MasterPasswordSetUp() {
  const loadCredentialStoreStatus = useAppStore((s) => s.loadCredentialStoreStatus);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");

  const handleSubmit = useCallback(async () => {
    // Reject on invalid input so the async Button returns to idle; the inline
    // error is the feedback.
    const invalid = validateNewMasterPassword(password, confirm);
    if (invalid) {
      setError(invalid);
      throw new Error(invalid);
    }
    setError("");
    try {
      await setUpMasterPassword(password);
    } catch (err) {
      setError(errorMessage(err));
      throw err;
    }
    setPassword("");
    setConfirm("");
    // The section turns into the master-password options in place.
    await loadCredentialStoreStatus();
  }, [password, confirm, loadCredentialStoreStatus]);

  return (
    <form className="settings-panel__inline-dialog" data-testid="master-password-set-up">
      <h4 className="settings-panel__inline-dialog-title">{t("savedPasswords.setUp.title")}</h4>
      <p className="settings-panel__inline-dialog-text">{t("savedPasswords.setUp.text")}</p>
      <MasterPasswordSetupFields
        password={password}
        confirm={confirm}
        onPasswordChange={setPassword}
        onConfirmChange={setConfirm}
        error={error}
        inputClassName="settings-panel__inline-dialog-input"
        testIdPrefix="master-password-set-up"
      />
      <div className="settings-panel__inline-dialog-actions">
        <Button
          type="submit"
          variant="primary"
          size="sm"
          onClick={handleSubmit}
          errorToast={false}
          pendingLabel="Setting up…"
          data-testid="master-password-set-up-confirm"
        >
          {t("savedPasswords.masterPassword.create")}
        </Button>
      </div>
    </form>
  );
}

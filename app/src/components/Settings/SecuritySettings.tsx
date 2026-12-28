import { useState, useCallback, useEffect } from "react";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { currentSettingsView } from "@/store/settingsBridge";
import { frontendLog } from "@/utils/frontendLog";
import type { CredentialMigrationStatus, CredentialStorageMode } from "@/types/credential";
import {
  countSavedCredentials,
  markCredentialStorageChosen,
  switchCredentialStore,
  changeMasterPassword,
  enableBiometricUnlock,
  isWrongMasterPasswordError,
  setAutoLockTimeout,
} from "@/services/api";
import {
  Button,
  Callout,
  InlineStatus,
  RadioGroup,
  SecretField,
  Select,
  toast,
} from "@/components/ui";
import type { CalloutTone } from "@/components/ui";
import { SettingsField } from "./SettingsField";
import { PasswordBackupLink } from "./PasswordBackupLink";
import { SharedCredentialsSettings } from "./SharedCredentialsSettings";
import { SavedConnectionSecretsSettings } from "./SavedConnectionSecretsSettings";
import { OsKeychainUnavailableNotice } from "./OsKeychainUnavailableNotice";
import { PortableSystemStoreNotice } from "./PortableSystemStoreNotice";
import { BiometricUnlockSettings } from "./BiometricUnlockSettings";
import { MasterPasswordSetupFields } from "@/components/CredentialStorage/MasterPasswordSetupFields";
import { credentialStorageRadioOptions } from "@/components/CredentialStorage/credentialStorageOptions";
import { validateNewMasterPassword } from "@/utils/masterPasswordValidation";
import { useOsAuthInfo } from "@/hooks/useOsAuthInfo";
import { t, tf } from "@/i18n/catalog";
import { errorMessage } from "@/utils/errorMessage";
import {
  needsSwitchConfirm,
  remainingTitle,
  switchConfirmCopy,
  switchProgressLabel,
  switchResultSummary,
  trustedSavedCount,
  SWITCH_RESULT_FADE_MS,
  SWITCH_RESULT_VISIBLE_MS,
  type SavedPasswordCount,
  type SwitchResultView,
} from "./credentialSwitchCopy";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { MasterPasswordSetUp } from "./MasterPasswordSetUp";
import { ResetBackupRestore } from "./ResetBackupRestore";
import { clock } from "@/utils/clock";
import { credentialStorageNeedsChoice } from "@/utils/credentialStorageChoice";
import {
  CREDENTIAL_STORAGE_NOT_CHOSEN_TEXT,
  credentialStorageChoices,
  systemStoreUnreachableText,
} from "@/utils/credentialStorageCopy";
import { PasswordLockState } from "./PasswordLockState";
import {
  DEFAULT_CREDENTIAL_AUTO_LOCK_MINUTES,
  registeredDefaultState,
} from "./settingDefaultRules";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";
import { useSettingsSave } from "./settingsSave";

interface SecuritySettingsProps {
  visibleFields?: Set<string>;
}

/**
 * Settings ▸ Passwords test id of each storage-mode card. The cards themselves
 * (order, names, descriptions, badge) come from the shared option list the
 * first-use chooser renders too (#5553).
 */
const STORAGE_MODE_TEST_IDS: { mode: CredentialStorageMode; testId: string }[] = [
  { mode: "os_keychain", testId: "storage-mode-os-keychain" },
  { mode: "master_password", testId: "storage-mode-master-password" },
  { mode: "none", testId: "storage-mode-none" },
];

function storageModeTestId(mode: CredentialStorageMode): string {
  return STORAGE_MODE_TEST_IDS.find((o) => o.mode === mode)?.testId ?? mode;
}

/**
 * The one action under the storage cards that starts a switch to the chosen
 * card (#9432). Choosing a card only picks it; this names what pressing the
 * button does. Before any choice exists (#6695), "Don't save passwords" only
 * records the choice, so it carries no ellipsis.
 */
function switchActionLabel(
  mode: CredentialStorageMode,
  needsChoice: boolean,
  portable: boolean
): string {
  if (mode === "none") {
    return needsChoice ? t("savedPasswords.switch.chooseNone") : t("savedPasswords.switch.none");
  }
  const label =
    credentialStorageChoices(undefined, portable).find((c) => c.mode === mode)?.label ?? mode;
  return tf("savedPasswords.switch.action", { mode: label });
}

/**
 * How many passwords the current store holds, for the switch confirmation
 * (#5837). Unknown (`null`) when the count cannot be read.
 */
async function readSavedCount(from: CredentialStorageMode): Promise<SavedPasswordCount> {
  try {
    return trustedSavedCount(from, await countSavedCredentials());
  } catch {
    return null;
  }
}

interface AutoLockOption {
  value: number;
  label: string;
}

const AUTO_LOCK_OPTIONS: AutoLockOption[] = [
  { value: 0, label: "Never" },
  { value: 5, label: "5 minutes" },
  { value: 15, label: "15 minutes" },
  { value: 30, label: "30 minutes" },
  { value: 60, label: "1 hour" },
];

/** The default auto-lock option as shown, named by the reset button. */
const AUTO_LOCK_DEFAULT_LABEL = AUTO_LOCK_OPTIONS.find(
  (opt) => opt.value === DEFAULT_CREDENTIAL_AUTO_LOCK_MINUTES
)?.label;

/** The auto-lock field's label, also the setting's name in a failure toast. */
const AUTO_LOCK_LABEL = "Auto-lock timeout";

/** The store's timeout for an auto-lock setting: `0` ("Never") is no timeout. */
function autoLockTimeoutMinutes(value: number): number | null {
  return value === 0 ? null : value;
}

/** Auto-lock options as string-valued Select options, hoisted so they are not rebuilt each render. */
const AUTO_LOCK_SELECT_OPTIONS = AUTO_LOCK_OPTIONS.map((opt) => ({
  value: String(opt.value),
  label: opt.label,
}));

/** The callout tone of each storage switch outcome (#9712). */
const MIGRATION_RESULT_TONE: Record<CredentialMigrationStatus, CalloutTone> = {
  success: "success",
  partial: "warning",
  failed: "danger",
};

/**
 * Settings ▸ Passwords (category id `security`): where saved passwords are kept,
 * the master password options, shared credentials and backing them up. The
 * trust lists and the local-programs switch have their own pages (#6677).
 */
export function SecuritySettings({ visibleFields }: SecuritySettingsProps) {
  const credentialStoreStatus = useAppStore((s) => s.credentialStoreStatus);
  const loadCredentialStoreStatus = useAppStore((s) => s.loadCredentialStoreStatus);
  const setCredentialStoreStatus = useAppStore((s) => s.setCredentialStoreStatus);
  const requestUnlock = useAppStore((s) => s.requestUnlock);
  const isPortableMode = useAppStore((s) => s.isPortableMode);
  const settings = useProjectedSettings();
  const saveSettings = useSettingsSave();

  const [switching, setSwitching] = useState(false);
  const [confirmSwitch, setConfirmSwitch] = useState<CredentialStorageMode | null>(null);
  const [masterPasswordSetup, setMasterPasswordSetup] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [migrationResult, setMigrationResult] = useState<SwitchResultView | null>(null);
  const [resultFading, setResultFading] = useState(false);
  /** Saved passwords in the current store, read when a switch starts (#5837). */
  const [savedCount, setSavedCount] = useState<SavedPasswordCount>(null);
  /** The mode being switched to: the cards show it at once while the switch runs (#5837). */
  const [pendingMode, setPendingMode] = useState<CredentialStorageMode | null>(null);
  /** A switch that needed no confirmation failed; shown under the cards. */
  const [directSwitchError, setDirectSwitchError] = useState("");

  const [changingPassword, setChangingPassword] = useState(false);
  const [currentPasswordInput, setCurrentPasswordInput] = useState("");
  const [changeNewPassword, setChangeNewPassword] = useState("");
  const [changeConfirmPassword, setChangeConfirmPassword] = useState("");
  const [changePasswordError, setChangePasswordError] = useState("");
  /** Errors that belong on one field: the current password, the new one (#8645). */
  const [currentPasswordError, setCurrentPasswordError] = useState("");
  const [newPasswordError, setNewPasswordError] = useState("");
  const { info: osAuthInfo, refresh: refreshOsAuthInfo } = useOsAuthInfo();
  /** Biometric unlock is on: changing the master password turns it off (#8645). */
  const biometricMethod = osAuthInfo?.biometricUnlock.enabled
    ? osAuthInfo.biometricUnlock.methodLabel
    : null;

  const currentMode = credentialStoreStatus?.mode ?? "none";
  // Reported only before a choice: `false` when the system store can't be
  // reached, so the cards badge Master password and say why (#9484, as #9477).
  const systemStoreReachable = credentialStoreStatus?.systemStoreReachable;
  // No choice made yet (#6695): storage is off by default, but no card is
  // selected, so "Don't save passwords" is not shown as the user's choice while
  // the first save still asks where to keep passwords.
  const needsChoice = credentialStorageNeedsChoice(credentialStoreStatus);
  const shownMode = pendingMode ?? (needsChoice ? "" : currentMode);
  // The card the user has picked but not switched to yet (#9432). Arrow keys
  // move the selection in a radio group, so picking a card must have no side
  // effect: only the switch button below acts. A pick belongs to the mode it
  // was made from, so it lapses once the shown mode changes.
  const [picked, setPicked] = useState<{ mode: CredentialStorageMode; from: string } | null>(null);
  const chosenMode: CredentialStorageMode | "" =
    picked && picked.from === shownMode ? picked.mode : shownMode;
  const switchCopy = confirmSwitch
    ? switchConfirmCopy(currentMode, confirmSwitch, savedCount)
    : null;
  const progressLabel = switchProgressLabel(currentMode, pendingMode ?? currentMode, savedCount);

  const inMasterPassword = shownMode === "master_password" && currentMode === "master_password";
  /** Master-password mode without a file: right after a reset (#9017). */
  const masterPasswordNeedsSetUp =
    inMasterPassword && credentialStoreStatus?.status === "unavailable";
  const masterPasswordOptions = inMasterPassword && !masterPasswordNeedsSetUp;

  const show = (field: string): boolean => !visibleFields || visibleFields.has(field);

  const resetSwitchDialogs = useCallback(() => {
    setConfirmSwitch(null);
    setMasterPasswordSetup(false);
    setNewPassword("");
    setConfirmPassword("");
    setPasswordError("");
    setDirectSwitchError("");
    setMigrationResult(null);
  }, []);

  // A clean success is news for a few seconds, then fades out (#5837). A
  // partial or failed switch stays until the next switch: it needs action.
  useEffect(() => {
    setResultFading(false);
    if (migrationResult?.status !== "success") return;
    const fade = clock.setTimeout(() => setResultFading(true), SWITCH_RESULT_VISIBLE_MS);
    const clear = clock.setTimeout(
      () => setMigrationResult(null),
      SWITCH_RESULT_VISIBLE_MS + SWITCH_RESULT_FADE_MS
    );
    return () => {
      clock.clearTimeout(fade);
      clock.clearTimeout(clear);
    };
  }, [migrationResult]);

  const resetChangePasswordDialog = useCallback(() => {
    setChangingPassword(false);
    setCurrentPasswordInput("");
    setChangeNewPassword("");
    setChangeConfirmPassword("");
    setChangePasswordError("");
    setCurrentPasswordError("");
    setNewPasswordError("");
  }, []);

  /**
   * Runs the switch to `targetMode`. The cards show the target at once and a
   * progress line says what is happening (#5837); a failure puts the cards
   * back on the current mode and rethrows for the caller to show.
   */
  const runSwitch = useCallback(
    async (targetMode: CredentialStorageMode, masterPassword?: string) => {
      const previousMode = currentMode;
      setSwitching(true);
      setPendingMode(targetMode);
      setPasswordError("");
      setDirectSwitchError("");
      setMigrationResult(null);
      try {
        const result = await switchCredentialStore(targetMode, masterPassword);
        setMigrationResult({ ...result, targetMode, previousMode });
        setConfirmSwitch(null);
        setMasterPasswordSetup(false);
        setNewPassword("");
        setConfirmPassword("");
        setPicked(null);
        await loadCredentialStoreStatus();
        // The outcome is confirmed once, by the inline result banner
        // (status/alert role by outcome) — never a toast on top of it (#5629).
      } finally {
        setPendingMode(null);
        setSwitching(false);
      }
    },
    [currentMode, loadCredentialStoreStatus]
  );

  /**
   * Begins a storage-mode switch. Switching *away* from an existing master-password
   * store touches encrypted data (it must be decrypted to migrate/discard), so when
   * that store is locked this routes through the shared unlock flow first — the same
   * gate the change-password flow uses.
   *
   * A switch that moves or deletes saved passwords asks first, naming how many and
   * from where (#5837); one with nothing saved switches at once. A master password
   * always shows its setup form.
   *
   * A system store the backend found unreachable (#9484) is probed again first;
   * still unreachable, the switch stops with the same reason line its card shows.
   */
  const handleModeSelect = useCallback(
    async (mode: CredentialStorageMode) => {
      if (switching) return;
      if (mode === "none" && needsChoice) {
        // Picking "Don't save passwords" here records the choice, as the
        // first-use chooser does; storage stays off.
        try {
          setCredentialStoreStatus(await markCredentialStorageChosen());
        } catch (err) {
          setDirectSwitchError(errorMessage(err));
        }
        return;
      }
      if (mode === currentMode) return;
      if (mode === "os_keychain" && systemStoreReachable === false) {
        // The keyring may have started since; only a fresh probe may say so.
        await loadCredentialStoreStatus();
        const fresh = useAppStore.getState().credentialStoreStatus?.systemStoreReachable;
        if (fresh === false) {
          setDirectSwitchError(systemStoreUnreachableText());
          return;
        }
      }
      if (
        currentMode === "master_password" &&
        mode !== "master_password" &&
        credentialStoreStatus?.status === "locked"
      ) {
        const unlocked = await requestUnlock();
        if (!unlocked) return;
      }
      resetSwitchDialogs();
      // Nothing is stored without storage, so the count needs no backend
      // call there and the setup form opens in the same tick.
      const count = currentMode === "none" ? 0 : await readSavedCount(currentMode);
      setSavedCount(count);
      if (mode === "master_password") {
        setMasterPasswordSetup(true);
        setConfirmSwitch(mode);
        return;
      }
      if (needsSwitchConfirm(currentMode, mode, count)) {
        setConfirmSwitch(mode);
        return;
      }
      try {
        await runSwitch(mode);
      } catch (err) {
        setDirectSwitchError(errorMessage(err));
      }
    },
    [
      currentMode,
      needsChoice,
      systemStoreReachable,
      loadCredentialStoreStatus,
      setCredentialStoreStatus,
      switching,
      credentialStoreStatus?.status,
      requestUnlock,
      resetSwitchDialogs,
      runSwitch,
    ]
  );

  /**
   * Picks a card without acting on it (#9432): the arrow keys select as they
   * move, so a keyboard user arrowing through the options must not open a
   * form, a confirmation or the unlock prompt. Picking another card closes a
   * confirmation that was open for a different one.
   */
  const handleModePick = useCallback(
    (mode: CredentialStorageMode) => {
      setPicked({ mode, from: shownMode });
      setDirectSwitchError("");
      if (confirmSwitch && confirmSwitch !== mode) resetSwitchDialogs();
    },
    [shownMode, confirmSwitch, resetSwitchDialogs]
  );

  /** Starts the switch to `mode` from an explicit action, keeping the cards on it. */
  const startSwitch = useCallback(
    (mode: CredentialStorageMode) => {
      setPicked({ mode, from: shownMode });
      void handleModeSelect(mode);
    },
    [shownMode, handleModeSelect]
  );

  /** Cancel in a switch dialog: the cards go back to the current mode. */
  const cancelSwitch = useCallback(() => {
    resetSwitchDialogs();
    setPicked(null);
  }, [resetSwitchDialogs]);

  const handleConfirmSwitch = useCallback(async () => {
    if (!confirmSwitch) return;
    if (confirmSwitch === "master_password") {
      // Reject (rather than return) on invalid input so the submit Button's async
      // lifecycle returns to idle instead of flashing success; the inline
      // passwordError is the feedback.
      const validationError = validateNewMasterPassword(newPassword, confirmPassword);
      if (validationError) {
        setPasswordError(validationError);
        throw new Error(validationError);
      }
    }
    try {
      await runSwitch(confirmSwitch, confirmSwitch === "master_password" ? newPassword : undefined);
    } catch (err) {
      // Shown inline in the still-open confirmation; no toast on top (#5629).
      setPasswordError(errorMessage(err));
      throw err; // keep the async Button in its error path (no success flash)
    }
  }, [confirmSwitch, newPassword, confirmPassword, runSwitch]);

  /**
   * Turn biometric unlock back on with the new master password after a change
   * dropped it (#8645): the OS asks for Touch ID / Windows Hello once. Says in
   * the confirmation whether it stayed on.
   */
  const reenrollBiometric = useCallback(
    async (method: string, newPassword: string) => {
      let kept = false;
      try {
        await enableBiometricUnlock(newPassword);
        kept = true;
      } catch (err) {
        frontendLog("settings", `Biometric unlock not re-enrolled: ${errorMessage(err)}`);
      }
      await refreshOsAuthInfo();
      if (kept) {
        // toast-policy: no-in-place-surface — a changed password has no on-screen state
        toast.success(tf("changeMasterPassword.done.biometricKept", { method }));
      } else {
        // toast-policy: explains-outcome — says the biometric unlock went off, and where to turn it on
        toast.info(tf("changeMasterPassword.done.biometricOff", { method }));
      }
    },
    [refreshOsAuthInfo]
  );

  const handleChangePassword = useCallback(async () => {
    // Reject (rather than return) on invalid input so the submit Button's async
    // lifecycle returns to idle instead of flashing success; each error sits on
    // its own field (no toast).
    const currentError = currentPasswordInput ? "" : t("changeMasterPassword.currentRequired");
    const newError = validateNewMasterPassword(changeNewPassword, changeConfirmPassword) ?? "";
    setCurrentPasswordError(currentError);
    setNewPasswordError(newError);
    setChangePasswordError("");
    if (currentError || newError) throw new Error(currentError || newError);

    try {
      await changeMasterPassword(currentPasswordInput, changeNewPassword);
    } catch (err) {
      // A wrong current password belongs on that field (#8645), found by the
      // backend's typed kind, never by its text (#9017).
      if (isWrongMasterPasswordError(err)) {
        setCurrentPasswordError(t("savedPasswords.wrongMasterPassword"));
      } else {
        setChangePasswordError(errorMessage(err));
      }
      throw err; // keep the async Button in its error path (inline error, no toast)
    }
    const newPassword = changeNewPassword;
    resetChangePasswordDialog();
    if (biometricMethod) {
      await reenrollBiometric(biometricMethod, newPassword);
    } else {
      // toast-policy: no-in-place-surface — a changed password has no on-screen state
      toast.success(t("changeMasterPassword.done"));
    }
  }, [
    currentPasswordInput,
    changeNewPassword,
    changeConfirmPassword,
    resetChangePasswordDialog,
    biometricMethod,
    reenrollBiometric,
  ]);

  /**
   * Opens the change-master-password dialog. changeMasterPassword requires an unlocked
   * store, so when the store is locked this routes through the shared unlock flow first
   * (matching the connect-flow gate) and only opens the dialog once the unlock succeeds —
   * avoiding the dead-end where submitting yields a raw "Store is locked" error with no
   * unlock affordance.
   */
  const handleOpenChangePassword = useCallback(async () => {
    if (credentialStoreStatus?.status === "locked") {
      const unlocked = await requestUnlock();
      if (!unlocked) return;
    }
    setChangingPassword(true);
  }, [credentialStoreStatus?.status, requestUnlock]);

  /**
   * Apply an auto-lock timeout, then store it (#7135). Applying first means a
   * timeout the store rejects is never saved; a save that fails afterwards puts
   * the live timeout back, so the running store matches what is stored and the
   * select (which shows the stored value) stays honest. Either failure is
   * toasted with a Retry.
   */
  const handleAutoLockChange = useCallback(
    async (value: number): Promise<void> => {
      const retry = () => void handleAutoLockChange(value);
      const previous =
        currentSettingsView().credentialAutoLockMinutes ?? DEFAULT_CREDENTIAL_AUTO_LOCK_MINUTES;
      try {
        await setAutoLockTimeout(autoLockTimeoutMinutes(value));
      } catch (err) {
        frontendLog("settings", `Failed to set the auto-lock timeout: ${errorMessage(err)}`);
        toast.failure({
          title: `Couldn't save “${AUTO_LOCK_LABEL}”`,
          reason: err,
          retry,
          id: "save-settings-error",
        });
        return;
      }
      // The shared save (#9431): "Saved" / "Not saved" beside the field.
      await saveSettings((s) => ({ ...s, credentialAutoLockMinutes: value }), {
        setting: AUTO_LOCK_LABEL,
        retry,
        onFailed: () => {
          setAutoLockTimeout(autoLockTimeoutMinutes(previous)).catch((err: unknown) =>
            frontendLog("settings", `Failed to restore the auto-lock timeout: ${errorMessage(err)}`)
          );
        },
      });
    },
    [saveSettings]
  );

  return (
    <div className="settings-panel__category">
      {show("credentialStorageMode") && (
        <div
          {...settingAnchorProps(settingAnchor("credentialStorageMode"))}
          className="settings-panel__section"
        >
          <SettingsSectionHeading data-testid="security-credential-storage-title">
            {t("savedPasswords.section.title")}
          </SettingsSectionHeading>
          <p className="settings-panel__description">{t("savedPasswords.section.description")}</p>

          <RadioGroup
            variant="cards"
            className="settings-panel__radio-group"
            value={chosenMode}
            onValueChange={(v) => handleModePick(v as CredentialStorageMode)}
            disabled={switching}
            aria-label="Storage mode"
            data-testid="storage-mode-group"
            options={credentialStorageRadioOptions(
              storageModeTestId,
              isPortableMode,
              systemStoreReachable
            )}
          />
          {chosenMode !== "" && chosenMode !== shownMode && !confirmSwitch && !switching && (
            <div className="settings-panel__inline-dialog-actions">
              <Button
                variant="primary"
                size="sm"
                onClick={() => startSwitch(chosenMode)}
                data-testid="storage-mode-switch-btn"
              >
                {switchActionLabel(chosenMode, needsChoice, isPortableMode)}
              </Button>
            </div>
          )}
          {currentMode === "os_keychain" &&
            credentialStoreStatus?.status === "unavailable" &&
            !confirmSwitch && (
              <OsKeychainUnavailableNotice
                onUseMasterPassword={() => startSwitch("master_password")}
                disabled={switching}
              />
            )}
          {/* A portable copy on the system store leaves its passwords on this
              computer (#7200); the unreachable-store notice already offers the switch. */}
          {isPortableMode &&
            currentMode === "os_keychain" &&
            credentialStoreStatus?.status !== "unavailable" &&
            !confirmSwitch && (
              <PortableSystemStoreNotice
                onUseMasterPassword={() => startSwitch("master_password")}
                disabled={switching}
              />
            )}
          {needsChoice && !pendingMode && (
            <p className="settings-panel__description" data-testid="storage-mode-not-chosen">
              {CREDENTIAL_STORAGE_NOT_CHOSEN_TEXT}
            </p>
          )}

          {masterPasswordSetup && confirmSwitch === "master_password" && (
            <form className="settings-panel__inline-dialog" data-testid="master-password-setup">
              <h4 className="settings-panel__inline-dialog-title">{switchCopy?.title}</h4>
              <p className="settings-panel__inline-dialog-text">{switchCopy?.text}</p>
              <MasterPasswordSetupFields
                password={newPassword}
                confirm={confirmPassword}
                onPasswordChange={setNewPassword}
                onConfirmChange={setConfirmPassword}
                error={passwordError}
                inputClassName="settings-panel__inline-dialog-input"
              />
              <div className="settings-panel__inline-dialog-actions">
                <Button variant="secondary" size="sm" onClick={cancelSwitch}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={switching}
                  onClick={handleConfirmSwitch}
                  errorToast={false}
                  pendingLabel={progressLabel}
                  data-testid="master-password-confirm-btn"
                >
                  {switchCopy?.action}
                </Button>
              </div>
            </form>
          )}

          {confirmSwitch && confirmSwitch !== "master_password" && (
            <div className="settings-panel__inline-dialog" data-testid="confirm-switch-dialog">
              <h4 className="settings-panel__inline-dialog-title">{switchCopy?.title}</h4>
              <p className="settings-panel__inline-dialog-text">{switchCopy?.text}</p>
              {passwordError && <InlineStatus kind="error" role="alert" message={passwordError} />}
              <div className="settings-panel__inline-dialog-actions">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={cancelSwitch}
                  data-testid="confirm-switch-cancel-btn"
                >
                  Cancel
                </Button>
                <Button
                  variant={switchCopy?.destructive ? "danger" : "primary"}
                  size="sm"
                  onClick={handleConfirmSwitch}
                  disabled={switching}
                  errorToast={false}
                  pendingLabel={progressLabel}
                  data-testid="confirm-switch-confirm-btn"
                >
                  {switchCopy?.action}
                </Button>
              </div>
            </div>
          )}

          {switching && !confirmSwitch && (
            <p
              className="settings-panel__description"
              role="status"
              data-testid="storage-switch-progress"
            >
              {progressLabel}
            </p>
          )}

          {directSwitchError && (
            <InlineStatus
              kind="error"
              role="alert"
              message={directSwitchError}
              testId="storage-switch-error"
            />
          )}

          {migrationResult && (
            <Callout
              tone={MIGRATION_RESULT_TONE[migrationResult.status]}
              className={`settings-panel__migration-result${resultFading ? " settings-panel__migration-result--fading" : ""}`}
              data-testid="migration-result"
              data-status={migrationResult.status}
              role={migrationResult.status === "success" ? "status" : "alert"}
            >
              <p>{switchResultSummary(migrationResult)}</p>
              {migrationResult.remaining.length > 0 && (
                <>
                  <p>{remainingTitle(migrationResult.previousMode)}</p>
                  <ul
                    className="settings-panel__migration-warnings"
                    data-testid="migration-remaining"
                  >
                    {migrationResult.remaining.map((entry) => (
                      <li key={entry}>{entry}</li>
                    ))}
                  </ul>
                </>
              )}
              {migrationResult.remaining.length === 0 && migrationResult.warnings.length > 0 && (
                <ul className="settings-panel__migration-warnings" data-testid="migration-warnings">
                  {migrationResult.warnings.map((warning, i) => (
                    <li key={i}>{warning}</li>
                  ))}
                </ul>
              )}
            </Callout>
          )}
        </div>
      )}

      {/* After "Remove saved passwords" the mode has no file yet (#9017):
          the only thing to do here is set the new master password. */}
      {masterPasswordNeedsSetUp && show("credentialStorageMode") && <MasterPasswordSetUp />}

      {masterPasswordOptions && (
        <>
          {show("credentialAutoLockMinutes") && (
            <div className="settings-panel__section">
              <SettingsSectionHeading>Master password options</SettingsSectionHeading>

              <PasswordLockState
                autoLockMinutes={
                  settings.credentialAutoLockMinutes ?? DEFAULT_CREDENTIAL_AUTO_LOCK_MINUTES
                }
              />

              <SettingsField
                anchor={settingAnchor("credentialAutoLockMinutes")}
                label={AUTO_LOCK_LABEL}
                hint={t("savedPasswords.autoLock.hint")}
                defaultState={registeredDefaultState(
                  "credentialAutoLockMinutes",
                  settings,
                  () => void handleAutoLockChange(DEFAULT_CREDENTIAL_AUTO_LOCK_MINUTES),
                  { defaultText: AUTO_LOCK_DEFAULT_LABEL }
                )}
              >
                <Select
                  data-testid="auto-lock-timeout"
                  value={String(
                    settings.credentialAutoLockMinutes ?? DEFAULT_CREDENTIAL_AUTO_LOCK_MINUTES
                  )}
                  onChange={(value) => void handleAutoLockChange(Number(value))}
                  options={AUTO_LOCK_SELECT_OPTIONS}
                />
              </SettingsField>

              <BiometricUnlockSettings />

              <SettingsField
                label="Master password"
                hint="The password that unlocks your saved passwords."
                actions={
                  <Button
                    variant="secondary"
                    size="sm"
                    data-testid="change-master-password-btn"
                    onClick={handleOpenChangePassword}
                    tooltip={
                      credentialStoreStatus?.status === "locked"
                        ? t("savedPasswords.locked.settings")
                        : undefined
                    }
                  >
                    Change master password
                  </Button>
                }
              />

              {changingPassword && (
                <form
                  className="settings-panel__inline-dialog"
                  data-testid="change-password-dialog"
                >
                  <h4 className="settings-panel__inline-dialog-title">Change master password</h4>
                  <SecretField
                    label={t("changeMasterPassword.current")}
                    inputClassName="settings-panel__inline-dialog-input"
                    value={currentPasswordInput}
                    onChange={(e) => setCurrentPasswordInput(e.target.value)}
                    autoComplete="current-password"
                    error={currentPasswordError || undefined}
                    errorTestId="change-master-password-current-error"
                    autoFocus
                    data-testid="change-master-password-current"
                  />
                  <MasterPasswordSetupFields
                    password={changeNewPassword}
                    confirm={changeConfirmPassword}
                    onPasswordChange={setChangeNewPassword}
                    onConfirmChange={setChangeConfirmPassword}
                    error={newPasswordError || changePasswordError}
                    inputClassName="settings-panel__inline-dialog-input"
                    testIdPrefix="change-master-password"
                    autoFocus={false}
                  />
                  {biometricMethod && (
                    <InlineStatus
                      kind="info"
                      message={tf("changeMasterPassword.biometric.note", {
                        method: biometricMethod,
                      })}
                      testId="change-master-password-biometric-note"
                    />
                  )}
                  <div className="settings-panel__inline-dialog-actions">
                    <Button variant="secondary" size="sm" onClick={resetChangePasswordDialog}>
                      Cancel
                    </Button>
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      onClick={handleChangePassword}
                      errorToast={false}
                      pendingLabel="Changing…"
                      data-testid="change-master-password-confirm-btn"
                    >
                      Change
                    </Button>
                  </div>
                </form>
              )}
            </div>
          )}
        </>
      )}

      {show("savedConnectionSecrets") && <SavedConnectionSecretsSettings />}

      {show("sharedCredentials") && <SharedCredentialsSettings />}

      {show("credentialStorageMode") && <ResetBackupRestore />}

      {show("credentialVaultBackup") && <PasswordBackupLink />}
    </div>
  );
}

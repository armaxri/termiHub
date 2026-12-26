import { useState, useCallback, useEffect } from "react";
import { Fingerprint } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { useAppStore } from "@/store/appStore";
import { useOsAuthInfo } from "@/hooks/useOsAuthInfo";
import {
  disableBiometricUnlock,
  enableBiometricUnlock,
  isBiometricUnlockError,
} from "@/services/api";
import { Button, InlineStatus, SecretField, Toggle, toast } from "@/components/ui";
import { SettingsField } from "./SettingsField";
import { errorMessage } from "@/utils/errorMessage";
import { t, tf } from "@/i18n/catalog";
import type { BiometricUnlockStatus } from "@/types/credential";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** User-facing message for a failed enable attempt. */
export function enableErrorMessage(err: unknown, methodLabel: string): string {
  if (!isBiometricUnlockError(err)) return errorMessage(err);
  switch (err.kind) {
    case "cancelled":
      return `${methodLabel} was canceled — unlock with ${methodLabel} was not turned on.`;
    case "wrongMasterPassword":
      return t("savedPasswords.wrongMasterPassword");
    default:
      return err.message;
  }
}

/** The protection note under the toggle: its tone and text. */
export interface ProtectionNote {
  /** `"warning"` renders with the warning-hint icon and colour (#5634). */
  tone: "warning" | "info";
  text: string;
}

/**
 * How the biometric-unlock key is protected (#3534, #5752), shown only while
 * the unlock is on. An OS-enforced key (Secure Enclave access control / Windows
 * Hello key credential) gets a short positive note; a key kept in the login
 * keychain, which termiHub itself guards, gets the plain warning.
 */
export function protectionNote(biometric: BiometricUnlockStatus): ProtectionNote | null {
  if (!biometric.enabled) return null;
  const method = biometric.methodLabel;
  if (biometric.protection === "osEnforced") {
    return { tone: "info", text: tf("biometricUnlock.note.osEnforced", { method }) };
  }
  const base = t("biometricUnlock.note.appProtected");
  const text = biometric.osEnforcedAvailable
    ? `${base} ${tf("biometricUnlock.note.upgradePending", { method })}`
    : base;
  return { tone: "warning", text };
}

/**
 * When the master password is needed again, shown with the protection note
 * while the unlock is on (#5876). The toggle's own hint stays one short line.
 */
export function biometricConditionsText(method: string): string {
  return tf("biometricUnlock.note.conditions", { method });
}

/**
 * Settings ▸ Passwords ▸ "Unlock with Touch ID / Windows Hello".
 *
 * Only rendered where the OS supports biometric verification. Turning it on
 * needs the master password **and** a successful OS verification; turning it
 * off deletes the stored key. The master password always keeps working.
 */
export function BiometricUnlockSettings() {
  const status = useAppStore((s) => s.credentialStoreStatus?.status);
  const requestUnlock = useAppStore((s) => s.requestUnlock);
  const { info, refresh } = useOsAuthInfo();
  const [enabling, setEnabling] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  const biometric = info?.biometricUnlock;
  const label = biometric?.methodLabel ?? "biometrics";

  // Never keep the master password around once the form closes.
  useEffect(() => {
    if (!enabling) setPassword("");
  }, [enabling]);

  const handleToggle = useCallback(
    async (on: boolean) => {
      setError("");
      if (on) {
        if (status === "locked" && !(await requestUnlock())) return;
        setEnabling(true);
        return;
      }
      setEnabling(false);
      try {
        await disableBiometricUnlock();
      } catch (err) {
        toast.failure({ title: `Couldn't turn off unlock with ${label}`, reason: err });
      } finally {
        await refresh();
      }
    },
    [status, requestUnlock, label, refresh]
  );

  const handleEnable = useCallback(async () => {
    if (!password) {
      setError("Enter your master password.");
      throw new Error("Enter your master password.");
    }
    setError("");
    try {
      await enableBiometricUnlock(password);
      setEnabling(false);
    } catch (err) {
      setError(enableErrorMessage(err, label));
      setPassword("");
      throw err; // keep the async Button in its error path (inline error)
    } finally {
      await refresh();
    }
  }, [password, label, refresh]);

  if (!biometric?.supported) return null;
  const note = protectionNote(biometric);

  return (
    <div className="settings-panel__field" data-testid="biometric-unlock-settings">
      <SettingsField
        label={`Unlock with ${label}`}
        hint={`Use ${label} instead of typing your master password.`}
        hintTestId="biometric-unlock-hint"
      >
        <Toggle
          checked={biometric.enabled || enabling}
          onCheckedChange={(on) => void handleToggle(on)}
          aria-label={`Unlock with ${label}`}
          data-testid="biometric-unlock-toggle"
        />
      </SettingsField>
      {note && (
        <p
          className={[
            "settings-form__hint",
            "biometric-unlock__note",
            note.tone === "warning" ? "settings-form__hint--warning" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          data-testid="biometric-unlock-protection"
          data-tone={note.tone}
        >
          {note.tone === "warning" ? (
            <MEANING_ICONS.warning
              className={`ui-field__hint-icon ${MEANING_TONE_CLASS.warning}`}
              aria-hidden="true"
            />
          ) : null}
          <span>{note.text}</span>
        </p>
      )}
      {note && (
        <p
          className="settings-form__hint biometric-unlock__note"
          data-testid="biometric-unlock-conditions"
        >
          {biometricConditionsText(label)}
        </p>
      )}
      {enabling && !biometric.enabled && (
        <form className="settings-panel__inline-dialog" data-testid="biometric-unlock-enable-form">
          <h4 className="settings-panel__inline-dialog-title">Turn on unlock with {label}</h4>
          <SecretField
            label="Current master password"
            inputClassName="settings-panel__inline-dialog-input"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus
            data-testid="biometric-unlock-password"
          />
          {error && (
            <InlineStatus
              kind="error"
              role="alert"
              message={error}
              testId="biometric-unlock-error"
            />
          )}
          <div className="settings-panel__inline-dialog-actions">
            <Button variant="secondary" size="sm" onClick={() => setEnabling(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              icon={<Fingerprint size={ICON_SIZE.sm} />}
              onClick={handleEnable}
              errorToast={false}
              pendingLabel={`Waiting for ${label}…`}
              data-testid="biometric-unlock-enable-btn"
            >
              Turn on
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

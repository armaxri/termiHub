import { Button } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { credentialStoreName } from "@/utils/platform";

/** Props of {@link OsKeychainUnavailableNotice}. */
export interface OsKeychainUnavailableNoticeProps {
  /** Switch to the master-password store. */
  onUseMasterPassword: () => void;
  /** Whether a store switch is running, which disables the action. */
  disabled?: boolean;
}

/**
 * Settings ▸ Passwords notice for an OS keychain that cannot be reached
 * (#6964), for example Linux with no Secret Service: saved passwords can be
 * neither read nor saved, so it offers the master-password store instead. It
 * names this platform's store and gives its own next step (#7183).
 */
export function OsKeychainUnavailableNotice({
  onUseMasterPassword,
  disabled = false,
}: OsKeychainUnavailableNoticeProps) {
  // This platform's store and its own next step, never Linux advice elsewhere (#7183).
  const store = credentialStoreName();
  return (
    <div
      className="settings-panel__inline-dialog"
      role="alert"
      data-testid="os-keychain-unavailable"
    >
      <p className="settings-panel__inline-dialog-error">
        {tf("credentialStore.osKeychain.unavailable", {
          store: store.place,
          hint: store.unavailableHint,
        })}
      </p>
      <div className="settings-panel__inline-dialog-actions">
        <Button
          variant="secondary"
          size="sm"
          onClick={onUseMasterPassword}
          disabled={disabled}
          data-testid="os-keychain-unavailable-use-master-password"
        >
          {t("credentialStore.osKeychain.useMasterPassword")}
        </Button>
      </div>
    </div>
  );
}

import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf } from "@/i18n/catalog";
import { credentialStoreName } from "@/utils/platform";
import "@/components/CredentialStorage/CredentialStorageChooser.css";

/** Props of {@link PortableSystemStoreNotice}. */
export interface PortableSystemStoreNoticeProps {
  /** Switch to the master-password store. */
  onUseMasterPassword: () => void;
  /** Whether a store switch is running, which disables the action. */
  disabled?: boolean;
}

/**
 * Settings ▸ Passwords warning for a portable copy that keeps its passwords in
 * the system store (#7200): those passwords stay in this computer's store and
 * don't travel with the portable copy, so it offers the master-password vault
 * instead, the same switch {@link OsKeychainUnavailableNotice} offers. It names
 * this platform's store (#7183).
 */
export function PortableSystemStoreNotice({
  onUseMasterPassword,
  disabled = false,
}: PortableSystemStoreNoticeProps) {
  return (
    <div
      className="credential-storage-warning portable-store-notice"
      role="note"
      data-testid="portable-system-store-notice"
    >
      <MEANING_ICONS.warning
        size={ICON_SIZE.sm}
        className={`credential-storage-warning__icon ${MEANING_TONE_CLASS.warning}`}
        aria-hidden="true"
      />
      <div className="portable-store-notice__body">
        <p className="portable-store-notice__text">
          {tf("credentialStore.osKeychain.portable", { store: credentialStoreName().place })}
        </p>
        <div className="settings-panel__inline-dialog-actions">
          <Button
            variant="secondary"
            size="sm"
            onClick={onUseMasterPassword}
            disabled={disabled}
            data-testid="portable-system-store-use-master-password"
          >
            {t("credentialStore.osKeychain.useMasterPassword")}
          </Button>
        </div>
      </div>
    </div>
  );
}

import { Button, Callout } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { credentialStoreName } from "@/utils/platform";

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
    <Callout
      tone="warning"
      role="note"
      data-testid="portable-system-store-notice"
      actions={
        <Button
          variant="secondary"
          size="sm"
          onClick={onUseMasterPassword}
          disabled={disabled}
          data-testid="portable-system-store-use-master-password"
        >
          {t("credentialStore.osKeychain.useMasterPassword")}
        </Button>
      }
    >
      {tf("credentialStore.osKeychain.portable", { store: credentialStoreName().place })}
    </Callout>
  );
}

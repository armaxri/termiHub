import { t } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import type { CredentialStorageMode } from "@/types/credential";
import { credentialStorageOffText } from "@/utils/credentialStorageCopy";
import { credentialStoreName } from "@/utils/platform";
import { SettingsField } from "./SettingsField";
import { SettingsPageLink } from "./SettingsPageLink";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";
/**
 * Where the saved passwords are, in the words of the chosen store (#5860),
 * or `null` while passwords are not saved.
 */
export function passwordBackupText(mode: CredentialStorageMode): string | null {
  const where =
    mode === "os_keychain"
      ? `Passwords saved in ${credentialStoreName().place}`
      : mode === "master_password"
        ? t("savedPasswords.masterPassword.backupLink")
        : null;
  return where === null
    ? null
    : `${where} are backed up with your other data: Back up… in Backup & restore includes them, and Restore… brings them back.`;
}

/**
 * Settings ▸ Passwords ▸ Back up saved passwords: one backup flow (#5860).
 * Backup & restore backs the passwords up with everything else; this section says
 * so and goes there, instead of a second, passwords-only export.
 */
export function PasswordBackupLink() {
  const mode: CredentialStorageMode = useAppStore((s) => s.credentialStoreStatus?.mode) ?? "none";
  const text = passwordBackupText(mode);
  const storageOff = text === null;

  return (
    <div
      {...settingAnchorProps(settingAnchor("credentialVaultBackup"))}
      className="settings-panel__section"
      data-testid="password-backup"
      data-collapsed={storageOff ? "true" : undefined}
    >
      <SettingsSectionHeading>Back up saved passwords</SettingsSectionHeading>
      {/* With passwords not saved the section is its heading and the storage-off line (#5875). */}
      {storageOff ? (
        <p className="settings-panel__description" data-testid="password-backup-unavailable">
          {credentialStorageOffText("back up saved passwords")}
        </p>
      ) : (
        <SettingsField
          label="Backup & restore"
          hint={text}
          hintTestId="password-backup-description"
          actions={
            <SettingsPageLink to={{ category: "backup" }} data-testid="password-backup-open">
              Open backup &amp; restore
            </SettingsPageLink>
          }
        />
      )}
    </div>
  );
}

import { t } from "@/i18n/catalog";
import { useState, useCallback } from "react";
import { KeyRound } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import type { CredentialStorageMode } from "@/types/credential";
import { Button } from "@/components/ui";
import {
  credentialStorageChoices,
  credentialRestoreStorageOffText,
  SET_UP_CREDENTIAL_STORAGE_LABEL,
} from "@/utils/credentialStorageCopy";
import { openCredentialStorageSetup } from "@/components/CredentialStorage/openCredentialStorageSetup";
import { CredentialVaultImportDialog, type PickedFile } from "./CredentialVaultImportDialog";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { SettingsField } from "./SettingsField";
import "./BackupRestore.css";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";

/** Why passwords cannot be restored into the current store, or null. */
function unavailableReason(mode: CredentialStorageMode, status: string | undefined): string | null {
  if (mode === "none") return credentialRestoreStorageOffText();
  if (mode === "master_password" && status === "unavailable") {
    return "Set up a master password first.";
  }
  return null;
}

/**
 * Restoring passwords from an older Export vault file: why it is not possible
 * right now (or null), the action that opens it (unlocking a locked
 * master-password store first), and its dialog to render. Shared with Restore
 * backup, which offers it for such a file (#6813).
 */
export function useOlderPasswordImport() {
  const credentialStoreStatus = useAppStore((s) => s.credentialStoreStatus);
  const requestUnlock = useAppStore((s) => s.requestUnlock);
  const [open, setOpen] = useState(false);
  const [initialFile, setInitialFile] = useState<PickedFile | null>(null);

  const mode: CredentialStorageMode = credentialStoreStatus?.mode ?? "none";
  const status = credentialStoreStatus?.status;
  const reason = unavailableReason(mode, status);
  const storeLabel = credentialStorageChoices().find((c) => c.mode === mode)?.label ?? mode;

  /** Open the dialog, with a file already picked elsewhere when given (#8702). */
  const openImport = useCallback(
    async (file?: PickedFile) => {
      if (mode === "master_password" && status === "locked" && !(await requestUnlock())) return;
      setInitialFile(file ?? null);
      setOpen(true);
    },
    [mode, status, requestUnlock]
  );

  const dialog = (
    <CredentialVaultImportDialog
      open={open}
      onOpenChange={setOpen}
      modeLabel={storeLabel}
      initialFile={initialFile}
    />
  );
  return { reason, openImport, dialog };
}

/** The row label of the older passwords-only export (#8056). */
const OLDER_EXPORT_LABEL = "Older password export";

/**
 * Backup & restore ▸ restore passwords from a file an older termiHub exported
 * with Settings ▸ Security ▸ Export vault. Backing up is one flow
 * since #5860: passwords go into the backup with everything else; this
 * keeps the older files readable. A locked master-password store is unlocked
 * through the shared unlock flow first. While passwords cannot go anywhere, the
 * section says why and offers the way to set storage up instead (#6480): no
 * "here" without an action next to it.
 */
export function OlderPasswordImport() {
  const { reason, openImport, dialog } = useOlderPasswordImport();

  return (
    <div
      {...settingAnchorProps(settingAnchor("backupOlderPasswordExport"))}
      className="backup-restore__older"
      data-testid="older-password-import"
    >
      {reason ? (
        <SettingsField
          label={OLDER_EXPORT_LABEL}
          hint={
            <>
              {t("savedPasswords.olderExport.lead")}{" "}
              <span data-testid="older-password-import-unavailable">{reason}</span>
            </>
          }
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={openCredentialStorageSetup}
              data-testid="older-password-import-setup-storage"
            >
              {SET_UP_CREDENTIAL_STORAGE_LABEL}
            </Button>
          }
        />
      ) : (
        <SettingsField
          label={OLDER_EXPORT_LABEL}
          hint={t("savedPasswords.olderExport.hint")}
          actions={
            <Button
              variant="secondary"
              size="sm"
              icon={<KeyRound size={ICON_SIZE.sm} />}
              onClick={() => void openImport()}
              data-testid="older-password-import-btn"
            >
              Restore passwords from an older export…
            </Button>
          }
        />
      )}
      {dialog}
    </div>
  );
}

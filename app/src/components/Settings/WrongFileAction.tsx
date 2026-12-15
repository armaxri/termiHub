import { FileInput, KeyRound } from "lucide-react";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { OtherFileKind } from "@/types/backup";
import { openCredentialStorageSetup } from "@/components/CredentialStorage/openCredentialStorageSetup";
import { SET_UP_CREDENTIAL_STORAGE_LABEL } from "@/utils/credentialStorageCopy";

export interface WrongFileActionProps {
  /** What the picked file is instead of a backup. */
  kind: OtherFileKind;
  /** Why passwords cannot be restored right now, or null. */
  passwordsUnavailable: string | null;
  /** Open the connections import with the picked file. */
  onImportConnections: () => void;
  /** Open the restore of an older password export. */
  onRestorePasswords: () => Promise<void>;
}

/**
 * The way forward under Restore backup's error when the picked file is another
 * termiHub file (#6813): the import that file belongs to, as a button.
 */
export function WrongFileAction({
  kind,
  passwordsUnavailable,
  onImportConnections,
  onRestorePasswords,
}: WrongFileActionProps) {
  if (kind === "connectionsExport") {
    return (
      <div className="credential-vault__actions">
        <Button
          variant="secondary"
          size="sm"
          icon={<FileInput size={ICON_SIZE.sm} />}
          onClick={onImportConnections}
          data-testid="backup-restore-wrong-file-connections"
        >
          Import connections…
        </Button>
      </div>
    );
  }
  if (passwordsUnavailable) {
    return (
      <>
        <p className="credential-vault__note" data-testid="backup-restore-wrong-file-unavailable">
          {passwordsUnavailable}
        </p>
        <div className="credential-vault__actions">
          <Button
            variant="secondary"
            size="sm"
            onClick={openCredentialStorageSetup}
            data-testid="backup-restore-wrong-file-setup-storage"
          >
            {SET_UP_CREDENTIAL_STORAGE_LABEL}
          </Button>
        </div>
      </>
    );
  }
  return (
    <div className="credential-vault__actions">
      <Button
        variant="secondary"
        size="sm"
        icon={<KeyRound size={ICON_SIZE.sm} />}
        onClick={onRestorePasswords}
        data-testid="backup-restore-wrong-file-passwords"
      >
        Restore passwords from an older export…
      </Button>
    </div>
  );
}

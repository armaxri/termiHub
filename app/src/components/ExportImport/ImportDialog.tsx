import { useState, useCallback, useEffect } from "react";
import { FolderOpen } from "lucide-react";
import {
  classifyBackupFile,
  importConnectionsWithCredentials,
  isImportError,
  previewImport,
  readBackupHeader,
} from "@/services/api";
import type { ConnectionImportResult, ImportPreview } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { Modal, Button, InlineStatus, SecretField, toast } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { WrongFileAction } from "@/components/Settings/WrongFileAction";
import { useOlderPasswordImport } from "@/components/Settings/OlderPasswordImport";
import { BackupRestoreDialog } from "@/components/Settings/BackupRestoreDialog";
import type { PickedFile } from "@/components/Settings/CredentialVaultImportDialog";
import { useToastAfterClose } from "@/hooks/useToastAfterClose";
import "@/components/Settings/CredentialVault.css";
import "./ImportDialog.css";
import { errorMessage } from "@/utils/errorMessage";
import { failureListText } from "@/utils/failureList";
import { frontendLog } from "@/utils/frontendLog";
import { isImeComposing } from "@/utils/imeComposition";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { t } from "@/i18n/catalog";
import { chooseConnectionsFile } from "./chooseConnectionsFile";

/** `count` followed by `noun`, pluralized with a trailing "s" when not 1. */
function plural(count: number, noun: string): string {
  return `${count} ${noun}${count !== 1 ? "s" : ""}`;
}

/**
 * One-line summary of a completed connection import.
 *
 * Counts only the connections and agents actually added; ones the store
 * already held are skipped by the backend (#3689) and reported separately
 * (#4210, #4380). "Nothing imported" is only claimed when no agent was added
 * either (#4380). With a `destination` the connections are said to go "into"
 * it, like the other importers' result (#8700).
 */
export function importSummary(result: ConnectionImportResult, destination?: string): string {
  const { connectionsImported, connectionsSkipped, credentialsImported } = result;
  const { agentsImported, agentsSkipped } = result;
  const shared = result.sharedCredentialsImported;
  const credentials =
    credentialsImported > 0 ? ` and ${plural(credentialsImported, "credential")}` : "";

  const added: string[] = [];
  if (connectionsImported > 0) {
    const into = destination ? ` into ${destination}` : "";
    added.push(plural(connectionsImported, "connection") + credentials + into);
  }
  if (shared > 0) {
    added.push(plural(shared, "shared credential"));
  }
  if (agentsImported > 0) {
    // Agent credentials ride on the agents when no connection was added.
    added.push(plural(agentsImported, "agent") + (connectionsImported > 0 ? "" : credentials));
  }

  // "skipped N that already exist" may drop its noun only when connections are
  // the one kind mentioned; once agents appear, every count names its kind.
  const agentsMentioned = agentsImported > 0 || agentsSkipped > 0;
  const skipped: string[] = [];
  if (connectionsSkipped > 0) {
    skipped.push(
      connectionsImported > 0 && !agentsMentioned
        ? `${connectionsSkipped}`
        : plural(connectionsSkipped, "connection")
    );
  }
  if (agentsSkipped > 0) {
    skipped.push(plural(agentsSkipped, "agent"));
  }
  const verb = connectionsSkipped + agentsSkipped === 1 ? "exists" : "exist";

  if (added.length > 0) {
    let message = `Imported ${added.join(", ")}`;
    if (skipped.length > 0) {
      message += `, skipped ${skipped.join(" and ")} that already ${verb}`;
    }
    return message;
  }
  if (connectionsSkipped > 0 && agentsSkipped > 0) {
    return `Nothing imported — ${skipped.join(" and ")} already exist`;
  }
  if (connectionsSkipped === 1) {
    return "Nothing imported — the connection already exists";
  }
  if (connectionsSkipped > 1) {
    return `Nothing imported — all ${connectionsSkipped} connections already exist`;
  }
  if (agentsSkipped === 1) {
    return "Nothing imported — the agent already exists";
  }
  if (agentsSkipped > 1) {
    return `Nothing imported — all ${agentsSkipped} agents already exist`;
  }
  return "Nothing imported — the file contains no connections or agents";
}

/**
 * What the preview says about the file's connections (and agents) the store
 * already holds, which the import skips (#8700): "3 new connections · 2
 * already here (skipped)". `null` when nothing in the file is here yet.
 */
export function presentSummary(preview: ImportPreview): string | null {
  const { connectionCount, connectionsPresent, agentCount, agentsPresent } = preview;
  const parts: string[] = [];
  if (connectionsPresent > 0) {
    parts.push(
      `${plural(connectionCount - connectionsPresent, "new connection")} · ${connectionsPresent} already here (skipped)`
    );
  }
  if (agentsPresent > 0) {
    parts.push(
      `${plural(agentCount - agentsPresent, "new agent")} · ${agentsPresent} already here (skipped)`
    );
  }
  return parts.length > 0 ? parts.join("; ") : null;
}

/** What a file that is not a connections export is instead (#8700). */
type WrongFile = "backup" | "vaultExport" | null;

/** The plain-language error for a file the preview could not read (#8700). */
export function wrongFileMessage(kind: WrongFile): string {
  if (kind === "backup") {
    return "This is a termiHub backup, not a connections export. Restore it instead.";
  }
  if (kind === "vaultExport") {
    return "This is a password export from an older termiHub, not a connections export.";
  }
  return "This isn't a termiHub connections export.";
}

/**
 * Tell a full backup or an older password export from any other unreadable
 * file, so the dialog can offer the matching restore (#8700). Reading the
 * backup header needs no passphrase; nothing is decrypted.
 */
async function classifyWrongFile(json: string): Promise<WrongFile> {
  try {
    await readBackupHeader(json);
    return "backup";
  } catch {
    // Not a backup: maybe an older password export.
  }
  const kind = await withLoggedFallback(
    classifyBackupFile(json),
    null,
    "import_dialog",
    "could not tell what kind of file was picked"
  );
  return kind === "vaultExport" ? "vaultExport" : null;
}

/**
 * Settings ▸ Import & migration ▸ Import connections: preview a connections
 * export (what is new and what is already here), import it, and end like the
 * other importers with the result toast, Show and Undo (#8700). A file that
 * is not a connections export says so in plain words, keeps Cancel and
 * "Choose another file…", and offers the restore a backup or an older
 * password export belongs to.
 */
export function ImportDialog() {
  const open = useAppStore((s) => s.importDialogOpen);
  const fileContent = useAppStore((s) => s.importFileContent);
  const fileName = useAppStore((s) => s.importFileName);
  const setImportDialog = useAppStore((s) => s.setImportDialog);
  const loadFromBackend = useAppStore((s) => s.loadFromBackend);
  const announceSavedImport = useAppStore((s) => s.announceSavedImport);
  const afterClose = useToastAfterClose(open);
  const olderImport = useOlderPasswordImport();

  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [previewFailed, setPreviewFailed] = useState(false);
  const [wrongFile, setWrongFile] = useState<WrongFile>(null);
  const [importing, setImporting] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  // The picked backup goes along to the restore, so it is not picked twice (#8746).
  const [restoreFile, setRestoreFile] = useState<PickedFile | null>(null);

  useEffect(() => {
    if (open && fileContent) {
      setPassword("");
      setError("");
      setPreviewFailed(false);
      setWrongFile(null);
      setImporting(false);
      setPreview(null);

      let current = true;
      previewImport(fileContent)
        .then((result) => {
          if (current) setPreview(result);
        })
        .catch(async (err) => {
          frontendLog("import_dialog", `preview failed: ${errorMessage(err)}`);
          const kind = await classifyWrongFile(fileContent);
          if (!current) return;
          setPreview(null);
          setPreviewFailed(true);
          setWrongFile(kind);
          setError(wrongFileMessage(kind));
        });
      return () => {
        current = false;
      };
    }
    setPreview(null);
    return undefined;
  }, [open, fileContent]);

  const handleClose = useCallback(() => {
    setImportDialog(false, undefined);
  }, [setImportDialog]);

  const handleChooseAnother = useCallback(
    () => chooseConnectionsFile((json, name) => setImportDialog(true, json, name)),
    [setImportDialog]
  );

  /** Raise the import's outcome once the dialog has closed (#8700). */
  const announce = useCallback(
    (result: ConnectionImportResult) => {
      const notes = result.warnings;
      if (result.importedConnectionIds.length > 0) {
        void announceSavedImport({
          connectionIds: result.importedConnectionIds,
          createdFolderIds: result.createdFolderIds,
          message: (destination) => importSummary(result, destination),
          notes,
        });
        return;
      }
      const details = notes.length > 0 ? notes : undefined;
      const added = result.agentsImported + result.sharedCredentialsImported;
      if (added > 0) {
        // toast-policy: off-screen — the import runs from Settings, off the agents list
        toast.success(importSummary(result), { details, testId: "import-dialog-result" });
      } else {
        // toast-policy: explains-outcome — nothing was imported, and this says why
        toast.info(importSummary(result), { details, testId: "import-dialog-result" });
      }
    },
    [announceSavedImport]
  );

  const handleImport = useCallback(
    async (withCredentials: boolean) => {
      if (!fileContent) return;
      setImporting(true);
      setError("");

      try {
        const importPassword = withCredentials && password ? password : null;
        const result = await importConnectionsWithCredentials(fileContent, importPassword);
        // The connections' own result reloads the tree to find where they went.
        if (result.importedConnectionIds.length === 0) await loadFromBackend();
        afterClose(() => announce(result));
        handleClose();
      } catch (err) {
        // Classify by the backend's stable error `kind`, never by the English
        // message — so a localized or reworded backend string still yields the
        // tailored wrong-password affordance.
        if (isImportError(err)) {
          setError(err.kind === "wrongPassword" ? t("exportPassphrase.wrong") : err.message);
        } else {
          setError(errorMessage(err));
        }
      } finally {
        setImporting(false);
      }
    },
    [fileContent, password, loadFromBackend, afterClose, announce, handleClose]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === "Enter" && preview?.hasEncryptedCredentials && password) {
        handleImport(true);
      }
    },
    [handleImport, preview, password]
  );

  const cancel = (
    <Button variant="secondary" onClick={handleClose} disabled={importing}>
      Cancel
    </Button>
  );
  let footer: React.ReactNode;
  if (preview) {
    footer = (
      <>
        {cancel}
        {preview.hasEncryptedCredentials ? (
          <>
            <Button
              variant="secondary"
              onClick={() => handleImport(false)}
              disabled={importing}
              data-testid="import-without-credentials"
            >
              Skip credentials
            </Button>
            <Button
              variant="primary"
              onClick={() => handleImport(true)}
              disabled={importing || !password}
              data-testid="import-with-credentials"
            >
              Import with credentials
            </Button>
          </>
        ) : (
          <Button
            variant="primary"
            onClick={() => handleImport(false)}
            disabled={importing}
            data-testid="import-submit"
          >
            Import
          </Button>
        )}
      </>
    );
  } else if (previewFailed) {
    footer = (
      <>
        {cancel}
        <Button
          variant="primary"
          icon={<FolderOpen size={ICON_SIZE.sm} />}
          onClick={() => void handleChooseAnother()}
          data-testid="import-dialog-choose-another"
        >
          Choose another file…
        </Button>
      </>
    );
  } else {
    footer = cancel;
  }

  const present = preview ? presentSummary(preview) : null;
  const presentNames =
    preview && preview.presentConnectionNames.length > 0
      ? failureListText(preview.presentConnectionNames.map((name) => ({ name, reason: "" }))).list
      : null;

  return (
    <>
      <Modal
        open={open}
        onOpenChange={(v) => !v && handleClose()}
        title="Import connections"
        footer={footer}
        data-testid="import-dialog"
      >
        {preview ? (
          <>
            <p className="import-dialog__description" data-testid="import-dialog-preview">
              Found {preview.connectionCount} connection
              {preview.connectionCount !== 1 ? "s" : ""}
              {preview.folderCount > 0 &&
                `, ${preview.folderCount} folder${preview.folderCount !== 1 ? "s" : ""}`}
              {preview.agentCount > 0 &&
                `, ${preview.agentCount} agent${preview.agentCount !== 1 ? "s" : ""}`}
            </p>
            {present && (
              <div className="import-dialog__present" data-testid="import-dialog-present">
                <p className="import-dialog__description">{present}</p>
                {presentNames && (
                  <p className="import-dialog__hint" data-testid="import-dialog-present-names">
                    Already here: {presentNames}
                  </p>
                )}
              </div>
            )}

            {preview.hasEncryptedCredentials && (
              <div className="import-dialog__password-section">
                <p className="import-dialog__hint">
                  This file contains encrypted credentials. Enter the export passphrase to import
                  them.
                </p>
                <SecretField
                  label={t("exportPassphrase.label")}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={handleKeyDown}
                  autoFocus
                  data-testid="import-password"
                />
              </div>
            )}
          </>
        ) : (
          !previewFailed && <p className="import-dialog__description">Loading preview…</p>
        )}

        {error && (
          <InlineStatus kind="error" role="alert" message={error} testId="import-dialog-error" />
        )}
        {wrongFile === "backup" && (
          <div className="credential-vault__actions">
            <Button
              variant="secondary"
              size="sm"
              icon={<MEANING_ICONS.restoreBackup size={ICON_SIZE.sm} />}
              onClick={() => {
                if (fileContent) setRestoreFile({ name: fileName ?? "", text: fileContent });
                handleClose();
                setRestoreOpen(true);
              }}
              data-testid="import-dialog-restore-backup"
            >
              Restore backup…
            </Button>
          </div>
        )}
        {wrongFile === "vaultExport" && (
          <WrongFileAction
            kind="vaultExport"
            passwordsUnavailable={olderImport.reason}
            onImportConnections={() => {}}
            onRestorePasswords={async () => {
              const picked = fileContent ? { name: fileName ?? "", text: fileContent } : undefined;
              handleClose();
              await olderImport.openImport(picked);
            }}
          />
        )}
      </Modal>
      <BackupRestoreDialog
        open={restoreOpen}
        onOpenChange={setRestoreOpen}
        initialFile={restoreFile}
      />
      {olderImport.dialog}
    </>
  );
}

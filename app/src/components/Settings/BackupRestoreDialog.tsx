import { useState, useEffect, useCallback, useId, useRef } from "react";
import { open as openFileDialog } from "@/services/nativeDialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import {
  applyBackupRestore,
  classifyBackupFile,
  isVaultError,
  previewBackupRestore,
  readBackupHeader,
  restartAfterBackupRestore,
} from "@/services/api";
import type {
  BackupCredentialsPreview,
  BackupHeader,
  BackupRestorePreview,
  BackupRestoreRequest,
  BackupSectionPreview,
  OtherFileKind,
} from "@/types/backup";
import type { VaultConflictStrategy } from "@/types/credential";
import {
  Callout,
  Modal,
  Button,
  Checkbox,
  InlineStatus,
  SecretField,
  toast,
} from "@/components/ui";
import { errorMessage } from "@/utils/errorMessage";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { BackupSectionRow, isNothingNew, type SectionChoice } from "./BackupSectionRow";
import { BackupSwitchedOff } from "./BackupSwitchedOff";
import { startsOfChoice } from "@/utils/restoredStarts";
import { BackupCredentialsRow } from "./BackupCredentialsRow";
import { WrongFileAction } from "./WrongFileAction";
import { useOlderPasswordImport } from "./OlderPasswordImport";
import type { PickedFile } from "./CredentialVaultImportDialog";
import { getBasename } from "@/utils/paths";
import { useAppStore } from "@/store/appStore";
import { CREDENTIALS_NOT_RESTORED_TEXT } from "@/utils/credentialStorageCopy";
import { formatDateTime } from "@/utils/formatters";
import { midSentence } from "./backupExportForm";
import { useToastAfterClose } from "@/hooks/useToastAfterClose";
import { confirmAppRestart } from "@/utils/appRestartGuard";
import { BACKUP_DIALOG_COPY, type BackupDialogPurpose } from "./backupDialogPurpose";
import "./CredentialVault.css";
import "./BackupRestore.css";

interface BackupRestoreDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * A backup file already picked elsewhere, such as the JSON import's
   * "Restore backup…" pivot (#8746): the dialog opens on it, read and checked
   * like a fresh pick, so only the passphrase (if any) and Preview are left.
   */
  initialFile?: PickedFile | null;
  /**
   * Start with only these sections ticked and the credentials off, such as
   * the settings alone for "Import settings…" (#8914). Without it, the safe
   * defaults of {@link defaultChoices} apply.
   */
  preset?: readonly string[];
  /**
   * What the dialog is opened for (#8987): "settings" words it as "Import
   * settings" and says in one line that settings load on restart. Default
   * "backup".
   */
  purpose?: BackupDialogPurpose;
}

/** What the file line says when a file was handed over without a name (#8746). */
export const UNNAMED_FILE_TEXT = "Picked file";

/**
 * The warning under a restore that replaces parts (#6811): with a safety copy
 * the restore can be undone, without one it cannot.
 */
export function replaceWarningText(labels: string[], safetyCopy: boolean): string {
  const what = `Replace overwrites your current ${replacedSectionsText(labels)}: anything not in the backup is removed.`;
  return safetyCopy
    ? `${what} Your current setup is saved first, so you can undo this restore.`
    : `${what} This cannot be undone.`;
}

/** Why Restore is unavailable while nothing is ticked (#6695), beside the button. */
const NOTHING_CHOSEN_TEXT = "Tick at least one thing to restore.";

/**
 * Why Restore is unavailable while only parts that would change nothing are
 * ticked (#8701): no restore, so no restart for nothing.
 */
export const NOTHING_CHANGES_TEXT = "Nothing would change: the ticked parts match what you have.";

/** Whether a previewed section can be restored at all. */
function isRestorable(section: BackupSectionPreview): boolean {
  return section.status === "ok" || section.status === "migrated";
}

/**
 * A section the backup holds nothing for (#5935): restorable, not Settings
 * (which has no items to count), no items and nothing to say about it. These
 * fold into one line under the list and are left out of the restore, so an
 * empty part never triggers a restart or wipes anything.
 */
export function isEmptyInBackup(section: BackupSectionPreview): boolean {
  return (
    isRestorable(section) &&
    section.id !== "settings" &&
    section.itemCount === 0 &&
    section.notes.length === 0
  );
}

/**
 * Credentials the store could take but the backup holds none of (#7622): an
 * empty kind like the empty sections, folded into their line, not listed and
 * ticked.
 */
export function credentialsEmptyInBackup(
  credentials: BackupCredentialsPreview | null | undefined
): boolean {
  return !!credentials?.available && credentials.preview?.totalCount === 0;
}

/**
 * "Empty in this backup: tunnels, macros." — the empty kinds as one line,
 * named, so a user missing one can tell (#5935, #7956). Takes the sections, or
 * their labels when a kind is no section (Credentials).
 */
export function emptyInBackupLine(
  kinds: Array<BackupSectionPreview | string>,
  place = "this backup"
): string {
  const labels = kinds.map((k) => midSentence(typeof k === "string" ? k : k.label));
  return `Empty in ${place}: ${labels.join(", ")}.`;
}

/**
 * "Replace overwrites your current settings, trusted SSH host keys": section
 * labels lowercased at the start so the sentence stays in sentence case (#5631).
 */
export function replacedSectionsText(labels: string[]): string {
  return labels.map((l) => l.charAt(0).toLowerCase() + l.slice(1)).join(", ");
}

/**
 * Whether restoring a section the chosen way would change anything (#8701).
 * Merge adds new items and, on "Use backup", overwrites differing ones (a
 * section with a note may bring more, so it always counts);
 * Replace changes the store unless it already holds exactly the backup's
 * items. A choice that changes nothing is left out of the restore, so it never
 * restarts termiHub.
 */
export function choiceChangesSection(
  section: BackupSectionPreview,
  choice: SectionChoice
): boolean {
  if (section.id === "settings") return true;
  if (choice.mode === "replace") {
    return !isNothingNew(section) || section.currentCount !== section.unchangedCount;
  }
  return (
    section.newCount > 0 ||
    section.notes.length > 0 ||
    (section.conflictCount > 0 &&
      choice.conflicts === "overwrite" &&
      !section.conflictsKeepExisting)
  );
}

/**
 * The initial choice for each previewed section. Safe by default (#5824):
 * sections that can merge start ticked on Merge; a section that can only be
 * replaced (Settings) starts unticked, so Replace is always a deliberate pick.
 * A section with nothing new starts unticked too (#8701): ticking it would
 * restore nothing. A `preset` ticks only its sections instead (#8914).
 */
export function defaultChoices(
  preview: BackupRestorePreview,
  preset?: readonly string[]
): Record<string, SectionChoice> {
  const choices: Record<string, SectionChoice> = {};
  for (const s of preview.sections) {
    // A preset is the user's deliberate pick (#8914), so it may tick a Replace-only part.
    const wanted = preset ? preset.includes(s.id) : s.supportsMerge;
    choices[s.id] = {
      include: isRestorable(s) && wanted && !isEmptyInBackup(s) && !isNothingNew(s),
      mode: s.supportsMerge ? "merge" : "replace",
      conflicts: "skip",
    };
  }
  return choices;
}

/** "Created 23 Nov 2026 23:05 · termiHub 0.1.0": where the backup came from (#5824). */
export function backupOriginText(createdAt: string, appVersion: string): string {
  const created = `Created ${formatDateTime(createdAt) || createdAt}`;
  return appVersion ? `${created} · termiHub ${appVersion}` : created;
}

/**
 * Build the restore request from the dialog's choices. A ticked section whose
 * choice would change nothing is left out (#8701).
 */
export function buildRestoreRequest(
  preview: BackupRestorePreview,
  choices: Record<string, SectionChoice>,
  credentials: VaultConflictStrategy | null
): BackupRestoreRequest {
  return {
    sections: preview.sections
      .filter(
        (s) =>
          isRestorable(s) &&
          !isEmptyInBackup(s) &&
          !!choices[s.id]?.include &&
          choiceChangesSection(s, choices[s.id])
      )
      .map((s) => ({ id: s.id, mode: choices[s.id].mode, conflicts: choices[s.id].conflicts })),
    credentials,
  };
}

/**
 * Restore a backup: pick the file (+ passphrase) → per-section
 * preview → choose parts, merge or replace, and conflict handling → restore.
 * The backend applies the chosen parts all-or-nothing; termiHub then restarts
 * so the restored stores load fresh. The same dialog is "Import settings…"
 * with `purpose="settings"` (#8987).
 */
export function BackupRestoreDialog({
  open,
  onOpenChange,
  initialFile = null,
  preset,
  purpose = "backup",
}: BackupRestoreDialogProps) {
  const copy = BACKUP_DIALOG_COPY[purpose];
  const [fileName, setFileName] = useState("");
  const [fileContent, setFileContent] = useState("");
  const [header, setHeader] = useState<BackupHeader | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [preview, setPreview] = useState<BackupRestorePreview | null>(null);
  const [choices, setChoices] = useState<Record<string, SectionChoice>>({});
  const [restoreCredentials, setRestoreCredentials] = useState(false);
  const [credentialStrategy, setCredentialStrategy] = useState<VaultConflictStrategy>("skip");
  const [error, setError] = useState("");
  const nothingChosenId = useId();
  const fileNameId = useId();
  // Save what the restore changes first, so it can be undone (#6811).
  const [safetyCopy, setSafetyCopy] = useState(true);
  // A connections export or an older password export picked here by mistake:
  // the dialog offers its own import instead (#6813).
  const [wrongFile, setWrongFile] = useState<{
    kind: OtherFileKind;
    text: string;
    name: string;
  } | null>(null);
  const olderImport = useOlderPasswordImport();
  const setImportDialog = useAppStore((s) => s.setImportDialog);
  // A result raised while the dialog is open lands in its status line and
  // vanishes with it (#5830), so it is raised once the dialog closed (#6718).
  const afterClose = useToastAfterClose(open);
  const storageOff = useAppStore((s) => s.credentialStoreStatus?.mode === "none");
  const requestStorageChoice = useAppStore((s) => s.requestStorageChoice);

  // The latest file load; a load the dialog moved on from (closed, reopened or
  // another file picked) is dropped when it settles.
  const loadSeq = useRef(0);

  /**
   * Read and check a picked file (#8746): the one path for the dialog's own
   * pick and a file handed over by another dialog. A backup shows its header;
   * a file of another kind offers its own import (#6813).
   */
  const loadFile = useCallback(async (file: PickedFile) => {
    const seq = ++loadSeq.current;
    setError("");
    setWrongFile(null);
    try {
      const nextHeader = await readBackupHeader(file.text);
      if (seq !== loadSeq.current) return;
      setHeader(nextHeader);
      setFileContent(file.text);
      setFileName(file.name);
      setPreview(null);
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setHeader(null);
      setFileContent("");
      setError(isVaultError(err) ? err.message : `Could not read the file: ${errorMessage(err)}`);
      if (isVaultError(err) && err.kind === "invalidFile") {
        const kind = await withLoggedFallback(
          classifyBackupFile(file.text),
          null,
          "backup_restore",
          "could not tell what kind of file was picked"
        );
        if (kind && seq === loadSeq.current) setWrongFile({ kind, ...file });
      }
    }
  }, []);

  // Drop the file contents and passphrase whenever the dialog opens or closes;
  // a file handed over on open is read like a fresh pick (#8746).
  useEffect(() => {
    loadSeq.current++;
    setFileName("");
    setFileContent("");
    setHeader(null);
    setPassphrase("");
    setPreview(null);
    setChoices({});
    setRestoreCredentials(false);
    setCredentialStrategy("skip");
    setError("");
    setWrongFile(null);
    if (open && initialFile) void loadFile(initialFile);
  }, [open, initialFile, loadFile]);

  const handleChooseFile = useCallback(async () => {
    setError("");
    const selected = await openFileDialog({
      multiple: false,
      directory: false,
      filters: [{ name: copy.fileFilterName, extensions: ["json"] }],
    });
    if (typeof selected !== "string") return;
    let text: string;
    try {
      text = await readTextFile(selected);
    } catch (err) {
      loadSeq.current++;
      setWrongFile(null);
      setHeader(null);
      setFileContent("");
      setError(`Could not read the file: ${errorMessage(err)}`);
      return;
    }
    await loadFile({ name: getBasename(selected), text });
  }, [loadFile, copy.fileFilterName]);

  const handlePreview = useCallback(async () => {
    const validationError = !header
      ? "Choose a backup file first."
      : header.needsPassphrase && !passphrase
        ? "Enter the passphrase the backup was created with."
        : null;
    if (validationError) {
      setError(validationError);
      throw new Error(validationError);
    }
    setError("");
    try {
      const result = await previewBackupRestore(fileContent, passphrase || null);
      setPreview(result);
      setChoices(defaultChoices(result, preset));
      setRestoreCredentials(
        !preset &&
          (result.credentials?.available ?? false) &&
          !credentialsEmptyInBackup(result.credentials)
      );
    } catch (err) {
      setError(isVaultError(err) ? err.message : errorMessage(err));
      throw err;
    }
  }, [header, passphrase, fileContent, preset]);

  // Storage off (#5631): set a store up in place via the storage chooser, then
  // re-read the credentials preview so they can be restored into it. The
  // section choices made so far are kept.
  const handleSetUpStorage = useCallback(async () => {
    const outcome = await requestStorageChoice();
    if (outcome !== "os_keychain" && outcome !== "master_password") return;
    try {
      const result = await previewBackupRestore(fileContent, passphrase || null);
      setPreview((prev) => (prev ? { ...prev, credentials: result.credentials } : result));
      setRestoreCredentials(
        (result.credentials?.available ?? false) && !credentialsEmptyInBackup(result.credentials)
      );
    } catch (err) {
      setError(isVaultError(err) ? err.message : errorMessage(err));
    }
  }, [requestStorageChoice, fileContent, passphrase]);

  const request = preview
    ? buildRestoreRequest(preview, choices, restoreCredentials ? credentialStrategy : null)
    : null;
  const nothingChosen = !request || (request.sections.length === 0 && !request.credentials);
  // Something is ticked, yet none of it would change anything (#8701).
  const nothingChanges =
    nothingChosen &&
    !!preview?.sections.some(
      (s) => isRestorable(s) && !isEmptyInBackup(s) && choices[s.id]?.include
    );
  const nothingChosenText = nothingChanges ? NOTHING_CHANGES_TEXT : NOTHING_CHOSEN_TEXT;
  const replacing = preview?.sections.filter(
    (s) => isRestorable(s) && choices[s.id]?.include && choices[s.id]?.mode === "replace"
  );

  const handleRestore = useCallback(async () => {
    if (!request || nothingChosen) {
      setError(nothingChosenText);
      throw new Error(nothingChosenText);
    }
    setError("");
    try {
      // A restore of any part restarts termiHub: ask every window first, as a
      // quit does (#8569). Cancel restores nothing and keeps everything open.
      if (request.sections.length > 0 && !(await confirmAppRestart("restoreAndRestart"))) {
        return;
      }
      const result = await applyBackupRestore(fileContent, passphrase || null, request, {
        safetyCopy,
        source: fileName || null,
      });
      if (result.restartRequired) {
        // toast-policy: explains-outcome — says why termiHub restarts
        toast.success(copy.restoredRestarting);
        await restartAfterBackupRestore();
      } else {
        // toast-policy: off-screen — the restored credentials are not listed here
        afterClose(() => toast.success("Credentials restored."));
      }
      onOpenChange(false);
    } catch (err) {
      setError(isVaultError(err) ? err.message : errorMessage(err));
      throw err;
    }
  }, [
    request,
    nothingChosen,
    nothingChosenText,
    fileContent,
    passphrase,
    safetyCopy,
    fileName,
    onOpenChange,
    afterClose,
    copy.restoredRestarting,
  ]);

  const setChoice = useCallback((id: string, patch: Partial<SectionChoice>) => {
    setChoices((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  }, []);

  // Back to the file step (#8701): the file and passphrase stay, so a retry or
  // another passphrase needs no new pick; the preview and its choices go.
  const handleBack = useCallback(() => {
    setPreview(null);
    setChoices({});
    setRestoreCredentials(false);
    setCredentialStrategy("skip");
    setError("");
  }, []);

  // Connections first, then Credentials (security-relevant, so never below the
  // fold), then the other sections the backup holds something for; empty ones
  // fold into one line (#5935, as Back up does since #5847).
  const listed = preview?.sections.filter((s) => !isEmptyInBackup(s)) ?? [];
  const firstSections = listed.filter((s) => s.id === "connections");
  const otherSections = listed.filter((s) => s.id !== "connections");
  // Credentials the backup holds none of count as one more empty kind (#7622).
  const credentialsEmpty = credentialsEmptyInBackup(preview?.credentials);
  const emptyKinds: Array<BackupSectionPreview | string> = [
    ...(preview?.sections.filter(isEmptyInBackup) ?? []),
    ...(credentialsEmpty ? ["Credentials"] : []),
  ];
  const renderSection = (s: BackupSectionPreview) => (
    <BackupSectionRow
      key={s.id}
      section={s}
      choice={choices[s.id]}
      restorable={isRestorable(s)}
      onChange={(patch) => setChoice(s.id, patch)}
      undoable={safetyCopy}
    />
  );

  const willRestart = (request?.sections.length ?? 0) > 0;
  // Only the parts the restore really changes bring back entries switched off.
  const restoredIds = new Set(request?.sections.map((s) => s.id));
  const restoredChoices = Object.fromEntries(
    Object.entries(choices).map(([id, c]) => [id, { ...c, include: restoredIds.has(id) }])
  );
  // The backup carries credentials this restore leaves behind: say so beside
  // the primary action, so continuing is an informed choice (#5631).
  const credentialsSkipped = !!preview?.credentials && !preview.credentials.available;
  // A greyed Restore says why (#6695): nothing is ticked yet.
  const showNothingChosen = !!preview && nothingChosen;
  const footer = (
    <>
      {(credentialsSkipped || showNothingChosen) && (
        <span className="ui-modal__foot-note backup-restore__footer-notes">
          {showNothingChosen && (
            <span id={nothingChosenId} data-testid="backup-restore-nothing-chosen">
              {nothingChosenText}
            </span>
          )}
          {credentialsSkipped && (
            <span data-testid="backup-restore-credentials-skipped">
              {CREDENTIALS_NOT_RESTORED_TEXT}
            </span>
          )}
        </span>
      )}
      {/* Back replaces Cancel past the first step, as in Back up (#8701). */}
      {!preview ? (
        <Button variant="secondary" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
      ) : (
        <Button variant="secondary" onClick={handleBack} data-testid="backup-restore-back">
          Back
        </Button>
      )}
      {preview ? (
        <Button
          // A fresh Button: never inherit the Preview button's success state,
          // which painted Restore as a green outline (#5631).
          key="restore"
          // Replace without a safety copy cannot be undone: destructive then.
          variant={replacing && replacing.length > 0 && !safetyCopy ? "danger" : "primary"}
          onClick={handleRestore}
          errorToast={false}
          // A restart cancelled in the close decision restores nothing (#8569).
          successFlash={false}
          disabled={nothingChosen}
          aria-describedby={showNothingChosen ? nothingChosenId : undefined}
          pendingLabel="Restoring…"
          data-testid="backup-restore-submit"
        >
          {willRestart ? copy.restoreRestartLabel : copy.restoreLabel}
        </Button>
      ) : (
        <Button
          key="preview"
          type="submit"
          form="backup-restore-form"
          variant="primary"
          onClick={handlePreview}
          errorToast={false}
          // One rule with the older-export import (#8702): off until a file is
          // chosen, which the file line beside Choose file says; the
          // passphrase is checked on click.
          disabled={!header}
          aria-describedby={header ? undefined : fileNameId}
          pendingLabel="Reading backup…"
          data-testid="backup-restore-preview"
        >
          Preview
        </Button>
      )}
    </>
  );

  return (
    <>
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        title={<span data-testid="backup-restore-title">{copy.restoreTitle}</span>}
        footer={footer}
      >
        {!preview ? (
          <form id="backup-restore-form" className="credential-vault__form">
            <p className="credential-vault__note" data-testid="backup-restore-lead">
              {copy.restoreLead}
            </p>
            <div className="credential-vault__file-row">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleChooseFile()}
                data-testid="backup-restore-choose-file"
              >
                Choose file…
              </Button>
              <span id={fileNameId} data-testid="backup-restore-file-name">
                {fileName || (header ? UNNAMED_FILE_TEXT : "No file selected")}
              </span>
            </div>
            {header && (
              <p className="credential-vault__note" data-testid="backup-restore-header">
                Created {formatDateTime(header.createdAt) || header.createdAt}
                {header.appVersion ? ` by termiHub ${header.appVersion}` : ""}
                {header.encrypted ? " · encrypted" : " · not encrypted"}
              </p>
            )}
            {header?.needsPassphrase && (
              <SecretField
                label="Backup passphrase"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                data-testid="backup-restore-passphrase"
                fieldTestId="backup-restore-passphrase-field"
              />
            )}
          </form>
        ) : (
          <div className="credential-vault__form" data-testid="backup-restore-preview-panel">
            <p className="credential-vault__note" data-testid="backup-restore-preview-origin">
              {backupOriginText(preview.createdAt, preview.appVersion)}
              {fileName ? ` · ${fileName}` : ""}
            </p>
            <ul className="backup-restore__list" data-testid="backup-restore-sections">
              {firstSections.map(renderSection)}
              {preview.credentials && !credentialsEmpty && (
                <BackupCredentialsRow
                  credentials={preview.credentials}
                  include={restoreCredentials}
                  strategy={credentialStrategy}
                  onIncludeChange={setRestoreCredentials}
                  onStrategyChange={setCredentialStrategy}
                  onSetUpStorage={storageOff ? () => void handleSetUpStorage() : undefined}
                  undoable={safetyCopy}
                />
              )}
              {otherSections.map(renderSection)}
            </ul>
            {emptyKinds.length > 0 && (
              <p
                className="backup-restore__detail backup-restore__folded"
                data-testid="backup-restore-empty-sections"
              >
                {emptyInBackupLine(emptyKinds, copy.emptyIn)}
              </p>
            )}
            <BackupSwitchedOff entries={startsOfChoice(preview.switchedOff, restoredChoices)} />
            <label className="backup-restore__safety-copy">
              <Checkbox
                checked={safetyCopy}
                onCheckedChange={(next) => setSafetyCopy(next === true)}
                data-testid="backup-restore-safety-copy"
              />
              Save a safety copy first, so this restore can be undone
            </label>
            {replacing &&
              replacing.length > 0 &&
              (safetyCopy ? (
                <p className="credential-vault__note" data-testid="backup-restore-replace-warning">
                  {replaceWarningText(
                    replacing.map((s) => s.label),
                    safetyCopy
                  )}
                </p>
              ) : (
                <Callout tone="warning" data-testid="backup-restore-replace-warning">
                  {replaceWarningText(
                    replacing.map((s) => s.label),
                    safetyCopy
                  )}
                </Callout>
              ))}
            {willRestart && (
              <p className="credential-vault__note" data-testid="backup-restore-restart-note">
                {copy.restartNote}
              </p>
            )}
          </div>
        )}
        {error && (
          <InlineStatus kind="error" role="alert" message={error} testId="backup-restore-error" />
        )}
        {wrongFile && (
          <WrongFileAction
            kind={wrongFile.kind}
            passwordsUnavailable={olderImport.reason}
            onImportConnections={() => {
              onOpenChange(false);
              setImportDialog(true, wrongFile.text, wrongFile.name);
            }}
            onRestorePasswords={async () => {
              onOpenChange(false);
              // The picked file goes along: only the passphrase is left (#8702).
              await olderImport.openImport({ name: wrongFile.name, text: wrongFile.text });
            }}
          />
        )}
      </Modal>
      {olderImport.dialog}
    </>
  );
}

import { useState, useCallback, useEffect, useMemo } from "react";
import { save } from "@/services/nativeDialog";
import { exportConnectionsEncrypted, saveExportFile } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { Modal, Button, InlineStatus, RadioGroup, SecretField } from "@/components/ui";
import "./ExportDialog.css";
import { errorMessage } from "@/utils/errorMessage";
import type { PickItem } from "@/utils/exportPick";
import { ExportPicker } from "./ExportPicker";
import { NewSecretFields } from "@/components/CredentialStorage/NewSecretFields";
import { validateNewSecret } from "@/utils/newSecretRules";
import { MIN_EXPORT_PASSPHRASE_LENGTH } from "@/utils/passphraseStrength";
import { t } from "@/i18n/catalog";
import { useExportPick } from "./useExportPick";

const CONNECTION_NOUN = { one: "connection", many: "connections" };

type ExportMode = "plain" | "encrypted";

function counted(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * What goes into the file (#6480): the saved connections ticked in the picker
 * (#8203; all of them by default) with their folders, and the remote agents,
 * never automations or settings. Connections loaded from an external file are
 * not the app's own and are not exported. `folders` is left out of the text
 * when it is 0 or not known.
 */
export function exportScopeText(connections: number, folders: number, agents: number): string {
  const parts = [counted(connections, "connection", "connections")];
  if (folders > 0) parts[0] += ` in ${counted(folders, "folder", "folders")}`;
  if (agents > 0) parts.push(counted(agents, "remote agent", "remote agents"));
  return `Exports ${parts.join(" and ")}. Automations and settings are not included.`;
}

export function ExportDialog() {
  const open = useAppStore((s) => s.exportDialogOpen);
  const setOpen = useAppStore((s) => s.setExportDialogOpen);
  const storeMode = useAppStore((s) => s.credentialStoreStatus?.mode ?? "none");
  const { connections, folders } = useProjectedConnections();
  const { remoteAgents } = useProjectedAgents();
  // The picker lists the app's own connections (#8203), every one ticked at first.
  const items = useMemo<PickItem[]>(
    () =>
      connections
        .filter((c) => !c.sourceFile)
        .map((c) => ({ id: c.id, name: c.name, folderId: c.folderId })),
    [connections]
  );
  const ids = useMemo(() => items.map((i) => i.id), [items]);
  const { selected, setSelected, picked } = useExportPick(ids, open);
  const count = picked?.length ?? ids.length;
  // Unticking every connection leaves nothing to export; a library without
  // connections still exports its remote agents, as before.
  const nothingPicked = ids.length > 0 && count === 0;

  const [mode, setMode] = useState<ExportMode>("plain");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [masterPassword, setMasterPassword] = useState("");
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);

  // Reset the form and clear every secret whenever the dialog opens or closes.
  useEffect(() => {
    setMode("plain");
    setPassword("");
    setConfirmPassword("");
    setMasterPassword("");
    setError("");
    setExporting(false);
  }, [open]);

  // Exporting credentials from a master-password store re-authenticates, the
  // same as the credential-vault export (#3598). OS-keychain mode is verified
  // by the OS in the backend instead.
  const needsMasterPassword = mode === "encrypted" && storeMode === "master_password";

  // The backup's rules (#8646), mirrored from the backend: at least
  // MIN_EXPORT_PASSPHRASE_LENGTH characters and not the master password. The
  // length shows live under the first field; so does the master-password clash.
  const sameAsMaster = needsMasterPassword && password.length > 0 && password === masterPassword;
  const passwordValid =
    mode === "plain" ||
    (validateNewSecret(password, confirmPassword, {
      kind: "passphrase",
      min: MIN_EXPORT_PASSPHRASE_LENGTH,
    }) === null &&
      !sameAsMaster &&
      (!needsMasterPassword || masterPassword.length > 0));

  const handleExport = useCallback(async () => {
    if (!passwordValid) return;
    setExporting(true);
    setError("");

    try {
      const exportPassword = mode === "encrypted" ? password : null;
      const json = await exportConnectionsEncrypted(
        exportPassword,
        picked,
        needsMasterPassword ? masterPassword : null
      );

      const filePath = await save({
        defaultPath: "termihub-connections.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!filePath) {
        setExporting(false);
        return;
      }

      // Atomic and verified (#7687): a failed save keeps the file that was
      // there. The export may carry credentials, so it is private.
      await saveExportFile(filePath, json, { private: true });
      setOpen(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      // The master password is single-use: never keep it past an attempt.
      setMasterPassword("");
      setExporting(false);
    }
  }, [mode, password, masterPassword, needsMasterPassword, passwordValid, picked, setOpen]);

  return (
    <Modal
      open={open}
      onOpenChange={setOpen}
      title={<span data-testid="export-dialog-title">Export connections</span>}
      footer={
        <>
          <Button variant="secondary" onClick={() => setOpen(false)} disabled={exporting}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleExport}
            disabled={!passwordValid || exporting || nothingPicked}
            pendingLabel="Exporting…"
            errorToast={false}
            data-testid="export-submit"
          >
            Export
          </Button>
        </>
      }
    >
      <p className="export-dialog__scope" data-testid="export-scope">
        {exportScopeText(count, picked === null ? folders.length : 0, remoteAgents.length)}
      </p>

      <ExportPicker
        items={items}
        folders={folders}
        selected={selected}
        onChange={setSelected}
        noun={CONNECTION_NOUN}
        testIdPrefix="export-picker"
      />

      {/* Each option carries its own description, under its own label (#6480). */}
      <RadioGroup
        className="export-dialog__fieldset"
        variant="cards"
        value={mode}
        onValueChange={(v) => setMode(v as ExportMode)}
        aria-label="Export mode"
        options={[
          {
            value: "plain",
            label: "Without credentials",
            description: (
              <span data-testid="export-plain-hint">
                Shared credentials are exported by name only: the importing machine asks for their
                secrets.
              </span>
            ),
            "data-testid": "export-mode-plain",
          },
          {
            value: "encrypted",
            label: "With credentials (encrypted)",
            description: (
              <span data-testid="export-encrypted-hint">
                Passwords and shared credentials go into the file, locked with an export passphrase
                you choose.
              </span>
            ),
            "data-testid": "export-mode-encrypted",
          },
        ]}
      />

      {mode === "encrypted" && (
        <div className="export-dialog__password-section">
          <p className="export-dialog__warning" data-testid="export-warning">
            The credentials are encrypted with AES-256-GCM. You need this export passphrase to
            import them on another machine.
          </p>
          {needsMasterPassword && (
            <SecretField
              label="Current master password"
              value={masterPassword}
              onChange={(e) => setMasterPassword(e.target.value)}
              autoFocus
              data-testid="export-master-password"
            />
          )}
          <NewSecretFields
            secret={password}
            confirm={confirmPassword}
            onSecretChange={setPassword}
            onConfirmChange={setConfirmPassword}
            kind="passphrase"
            noun={t("exportPassphrase.noun")}
            min={MIN_EXPORT_PASSPHRASE_LENGTH}
            strength
            secretError={sameAsMaster ? t("exportPassphrase.sameAsMaster") : undefined}
            secretErrorTestId="export-password-same-as-master"
            autoFocus={!needsMasterPassword}
            testIdPrefix="export-password"
            inputTestId="export-password"
            confirmTestId="export-confirm-password"
            mismatchTestId="export-password-error"
          />
        </div>
      )}

      {error && <InlineStatus kind="error" role="alert" message={error} testId="export-error" />}
    </Modal>
  );
}

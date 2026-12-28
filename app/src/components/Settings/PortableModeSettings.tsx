import { useState, useCallback } from "react";
import { open } from "@/services/nativeDialog";
import { HardDrive } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import {
  getConfigDir,
  listConfigFiles,
  exportConfigToPortable,
  importConfigFromPortable,
  restartAfterBackupRestore,
} from "@/services/api";
import { Button, Callout, Checkbox, ConfirmDialog, InlineStatus, Modal } from "@/components/ui";
import { errorMessage } from "@/utils/errorMessage";
import { confirmAppRestart } from "@/utils/appRestartGuard";
import "./PortableModeSettings.css";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { DataLocationRow } from "./DataLocationRow";
import { labelsOf, migrationRows, summarizeLabels, type MigrationRow } from "./portableMigration";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";

type MigrationKind = "export" | "import";

interface MigrationDialogProps {
  kind: MigrationKind;
  targetDir: string;
  rows: MigrationRow[];
  onConfirm: (selectedFiles: string[]) => void;
  onCancel: () => void;
  isRunning: boolean;
  error: string | null;
}

/**
 * The file picker of the config migration (#9837), in the shared Modal: every
 * data file, the ones that exist where they are copied from ticked, and the
 * ones already at the other end marked "will be replaced".
 */
function MigrationDialog({
  kind,
  targetDir,
  rows,
  onConfirm,
  onCancel,
  isRunning,
  error,
}: MigrationDialogProps) {
  const [selected, setSelected] = useState<Set<string>>(
    new Set(rows.filter((r) => r.available).map((r) => r.name))
  );

  const toggle = useCallback((name: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) {
        next.delete(name);
      } else {
        next.add(name);
      }
      return next;
    });
  }, []);

  const isExport = kind === "export";
  const chosen = rows.filter((r) => selected.has(r.name)).map((r) => r.name);

  return (
    <Modal
      open
      onOpenChange={(next) => {
        if (!next && !isRunning) onCancel();
      }}
      title={isExport ? "Export your data to a folder" : "Import data from a folder"}
      size="lg"
      moreBelowRows=".portable-mode__migration-file"
      data-testid="migration-dialog"
      footer={
        <>
          <InlineStatus kind="error" message={error} testId="migration-dialog-error" />
          <Button
            variant="secondary"
            size="sm"
            onClick={onCancel}
            disabled={isRunning}
            data-testid="migration-cancel"
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => onConfirm(chosen)}
            disabled={chosen.length === 0 || isRunning}
            data-testid="migration-confirm"
          >
            {isRunning ? "Copying…" : isExport ? "Copy" : "Import…"}
          </Button>
        </>
      }
    >
      <p className="settings-panel__description">
        {isExport
          ? "Copy termiHub's data files from this computer to a folder, such as the data/ folder of a portable termiHub."
          : "Copy data files from a folder, such as the data/ folder of a portable termiHub, into the folder termiHub uses on this computer. termiHub restarts to load them."}
      </p>
      <div className="portable-mode__migration-files">
        {rows.map((r) => (
          <label
            key={r.name}
            className={`portable-mode__migration-file${!r.available ? " portable-mode__migration-file--missing" : ""}`}
          >
            <Checkbox
              checked={selected.has(r.name)}
              disabled={!r.available || isRunning}
              onCheckedChange={() => toggle(r.name)}
              aria-label={r.name}
            />
            <span className="portable-mode__migration-label">{r.label}</span>
            <span className="portable-mode__migration-filename">{r.name}</span>
            {!r.available ? (
              <span className="portable-mode__migration-absent">
                {isExport ? "not created yet" : "not in this folder"}
              </span>
            ) : (
              r.replaces && (
                <span className="portable-mode__migration-replaces">will be replaced</span>
              )
            )}
          </label>
        ))}
      </div>

      <div className="portable-mode__migration-dest">
        <span className="portable-mode__migration-dest-label">
          {isExport ? "Destination" : "Source"}:
        </span>
        <code className="portable-mode__migration-dest-path">{targetDir}</code>
      </div>
    </Modal>
  );
}

interface OpenMigration {
  kind: MigrationKind;
  dir: string;
  rows: MigrationRow[];
}

/**
 * Settings section for portable mode status and config migration.
 */
export function PortableModeSettings() {
  const isPortableMode = useAppStore((s) => s.isPortableMode);
  const [migration, setMigration] = useState<OpenMigration | null>(null);
  const [migrating, setMigrating] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  // Import: the chosen files, waiting for the user to confirm the replacement.
  const [pendingImport, setPendingImport] = useState<string[] | null>(null);
  const [migrationResult, setMigrationResult] = useState<{
    success: boolean;
    message: string;
  } | null>(null);

  const start = useCallback(async (kind: MigrationKind) => {
    const dir = await open({ directory: true, multiple: false });
    if (!dir) return;
    const picked = typeof dir === "string" ? dir : dir[0];
    setMigrationResult(null);
    try {
      // Both ends are listings of the one data file list (#9837).
      const [pickedFiles, liveFiles] = await Promise.all([
        listConfigFiles(picked),
        getConfigDir().then(listConfigFiles),
      ]);
      const rows =
        kind === "export"
          ? migrationRows(liveFiles, pickedFiles)
          : migrationRows(pickedFiles, liveFiles);
      setDialogError(null);
      setMigration({ kind, dir: picked, rows });
    } catch (err) {
      // Without this a failed listing is an unhandled rejection: the click silently does nothing.
      setMigrationResult({ success: false, message: errorMessage(err) });
    }
  }, []);

  const handleExport = useCallback(
    async (selectedFiles: string[]) => {
      if (!migration) return;
      setMigrating(true);
      setDialogError(null);
      try {
        const result = await exportConfigToPortable(migration.dir, selectedFiles);
        const copied = labelsOf(migration.rows, result.filesCopied);
        setMigration(null);
        setMigrationResult({
          success: true,
          message:
            copied.length > 0
              ? `Copied ${summarizeLabels(copied)} to ${migration.dir}.`
              : `Nothing was copied to ${migration.dir}.`,
        });
      } catch (err) {
        setDialogError(errorMessage(err));
      } finally {
        setMigrating(false);
      }
    },
    [migration]
  );

  const handleImport = useCallback(async () => {
    if (!migration || !pendingImport) return;
    const chosen = pendingImport;
    setPendingImport(null);
    // The import restarts termiHub: ask every window first, as a restore does
    // (#8569). Cancel imports nothing and keeps everything open.
    if (!(await confirmAppRestart("restoreAndRestart"))) return;
    setMigrating(true);
    setDialogError(null);
    try {
      await importConfigFromPortable(migration.dir, chosen);
    } catch (err) {
      setDialogError(errorMessage(err));
      setMigrating(false);
      return;
    }
    try {
      // The files are staged; the restart swaps them in before any store
      // loads, so this app cannot write its state back over them.
      await restartAfterBackupRestore();
    } catch (err) {
      setMigration(null);
      setMigrationResult({ success: false, message: errorMessage(err) });
    } finally {
      setMigrating(false);
    }
  }, [migration, pendingImport]);

  const confirmRows = migration && pendingImport ? migration.rows : [];
  const replaced = labelsOf(
    confirmRows.filter((r) => r.replaces),
    pendingImport ?? []
  );
  const added = labelsOf(
    confirmRows.filter((r) => !r.replaces),
    pendingImport ?? []
  );

  return (
    <div className="settings-panel__category" data-testid="portable-mode-settings">
      <SettingsSectionHeading>Portable mode</SettingsSectionHeading>

      <div {...settingAnchorProps(settingAnchor("portableMode"))} className="portable-mode__kv-row">
        <span className="portable-mode__kv-label">Status</span>
        <span
          className={`portable-mode__kv-value ${isPortableMode ? "portable-mode__kv-value--active" : "portable-mode__kv-value--inactive"}`}
          data-testid="portable-mode-status"
        >
          <HardDrive size={ICON_SIZE.sm} />
          {isPortableMode ? "Active" : "Inactive (installed mode)"}
        </span>
      </div>

      {/* The same data-location row as Stored data (#8405): the folder this
          app uses, in installed and portable mode alike, with Copy path and
          Reveal, and which config files exist there. */}
      <DataLocationRow />

      {isPortableMode && (
        <Callout tone="info" className="portable-mode__callout">
          termiHub detected a <code>portable.marker</code> file or <code>data/</code> directory next
          to the executable and is storing all data in the data/ directory alongside the app.
        </Callout>
      )}

      {!isPortableMode && (
        <Callout tone="info" className="portable-mode__callout">
          termiHub is running in installed mode. To enable portable mode, place a{" "}
          <code>portable.marker</code> file or <code>data/</code> directory next to the executable
          and restart.
        </Callout>
      )}

      <div
        {...settingAnchorProps(settingAnchor("portableMigration"))}
        className="settings-panel__section"
      >
        <SettingsSectionHeading level={4}>Config migration</SettingsSectionHeading>
        <p className="settings-panel__description">
          Copy configuration between installed and portable mode. Use Export to move your config to
          a portable drive, or Import to bring it back.
        </p>
        <div className="portable-mode__actions">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void start("export")}
            data-testid="export-config-btn"
          >
            Export to directory…
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void start("import")}
            data-testid="import-config-btn"
          >
            Import from directory…
          </Button>
        </div>
        <InlineStatus
          kind={migrationResult?.success === false ? "error" : "success"}
          message={migrationResult?.message ?? null}
          testId="migration-result"
        />
      </div>

      {migration && (
        <MigrationDialog
          key={`${migration.kind}:${migration.dir}`}
          kind={migration.kind}
          targetDir={migration.dir}
          rows={migration.rows}
          onConfirm={(files) =>
            migration.kind === "export" ? void handleExport(files) : setPendingImport(files)
          }
          onCancel={() => setMigration(null)}
          isRunning={migrating}
          error={dialogError}
        />
      )}

      <ConfirmDialog
        open={pendingImport !== null}
        onCancel={() => setPendingImport(null)}
        onConfirm={() => void handleImport()}
        variant="danger"
        title="Replace your data on this computer?"
        message={
          <>
            {replaced.length > 0 && (
              <p data-testid="migration-import-replaces">
                This replaces your current {summarizeLabels(replaced, 4)} with the copies in{" "}
                <code>{migration?.dir}</code>.
              </p>
            )}
            {added.length > 0 && (
              <p data-testid="migration-import-adds">
                It also brings in {summarizeLabels(added, 4)}.
              </p>
            )}
            <p>
              termiHub first saves a copy of your current data in its data folder, then restarts to
              load the imported data. Schedules, triggers, tunnels and file servers arrive switched
              off.
            </p>
          </>
        }
        confirmLabel="Import and restart"
        confirmVariant="danger"
        testIdBase="migration-import-confirm"
      />
    </div>
  );
}

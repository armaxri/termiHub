import { useId, useMemo, useState } from "react";
import { ConfirmDialog } from "@/components/ui";
import { useWorkspaceFiles } from "@/components/WorkspaceSidebar/useWorkspaceFiles";
import { ExportPickerDialog } from "@/components/ExportImport/ExportPickerDialog";
import { useAppStore } from "@/store/appStore";
import { useLockedStores } from "@/hooks/useLockedStores";
import { lockedCreateReason } from "@/utils/lockedStores";
import type { PickItem } from "@/utils/exportPick";
import { importPreviewMessage, importsWorkspace } from "@/services/workspaceImportPlan";
import { FileTransferActions } from "./FileTransferActions";
import { FileTransferHint } from "./FileTransferHint";
import { SettingsField } from "./SettingsField";
import { WorkspaceImportPreview } from "./WorkspaceImportPreview";
import { IMPORT_WORKSPACES_ANCHOR, settingAnchorProps } from "./settingsAnchors";

const WORKSPACE_NOUN = { one: "workspace", many: "workspaces" };

/** Why "Export workspaces…" is off (#9145). */
export const WORKSPACE_EXPORT_EMPTY_HINT = "No saved workspaces yet.";

/**
 * Settings → Import & migration → workspaces (#8178): moving workspaces between
 * termiHub installs as a JSON file, beside the automations. The Workspaces
 * sidebar's "Import or export…" lands here. Tabs of an imported workspace that
 * would run a command wait for confirmation (#4434). The export opens the
 * shared picker (#8203); the import opens a preview first (#8954).
 */
export function WorkspaceFileSettings() {
  const files = useWorkspaceFiles();
  const workspaces = useAppStore((s) => s.workspaces);
  const [picking, setPicking] = useState(false);
  const reasonId = useId();
  // A newer termiHub saved the workspaces: an import could not be saved (#9383).
  const importBlockedReason = useLockedStores().includes("workspaces")
    ? lockedCreateReason(["workspaces"])
    : undefined;
  // Nothing to export: Export is off and says why (#9145).
  const exportBlocked =
    workspaces.length === 0
      ? {
          id: reasonId,
          text: WORKSPACE_EXPORT_EMPTY_HINT,
          testId: "import-migration-workspaces-empty",
        }
      : undefined;
  const items = useMemo<PickItem[]>(
    () =>
      workspaces.map((w) => ({
        id: w.id,
        name: w.name,
        ...(w.description ? { detail: w.description } : {}),
      })),
    [workspaces]
  );
  return (
    <section
      className="import-migration__group"
      data-testid="import-migration-workspaces"
      {...settingAnchorProps(IMPORT_WORKSPACES_ANCHOR)}
    >
      <SettingsField
        label="Import / export workspaces"
        hint={
          <FileTransferHint exportBlocked={exportBlocked}>
            Move saved workspaces between termiHub installs as a JSON file. Tabs of an imported
            workspace that would run a command wait until you confirm them.
          </FileTransferHint>
        }
        actions={
          <FileTransferActions
            noun="workspaces"
            onImport={files.importFile}
            onExport={() => setPicking(true)}
            exportBlocked={exportBlocked}
            importBlockedReason={importBlockedReason}
            importTestId="import-migration-workspaces-import-btn"
            exportTestId="import-migration-workspaces-export-btn"
          />
        }
      />
      <ExportPickerDialog
        open={picking}
        onOpenChange={setPicking}
        title="Export workspaces"
        description="Pick the workspaces to export."
        items={items}
        noun={WORKSPACE_NOUN}
        onExport={files.exportPicked}
        testIdPrefix="workspace-export"
      />
      <ConfirmDialog
        confirmVariant="primary"
        open={files.pending !== null}
        title="Import workspaces?"
        size="lg"
        message={files.pending ? importPreviewMessage(files.pending.choices) : ""}
        confirmLabel="Import"
        confirmDisabledReason={
          files.pending?.choices.some(importsWorkspace)
            ? undefined
            : "Pick at least one workspace to import."
        }
        testIdBase="confirm-workspace-import"
        data-testid="confirm-workspace-import-dialog"
        onConfirm={files.confirm}
        onCancel={files.cancel}
      >
        {files.pending && (
          <WorkspaceImportPreview
            entries={files.pending.entries}
            choices={files.pending.choices}
            onChoiceChange={files.setChoice}
          />
        )}
      </ConfirmDialog>
    </section>
  );
}

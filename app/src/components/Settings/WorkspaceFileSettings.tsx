import { useMemo, useState } from "react";
import { ExportIcon, ImportIcon } from "@/components/ui/transferIcons";
import { Button, ConfirmDialog } from "@/components/ui";
import { useWorkspaceFiles } from "@/components/WorkspaceSidebar/useWorkspaceFiles";
import { ExportPickerDialog } from "@/components/ExportImport/ExportPickerDialog";
import { useAppStore } from "@/store/appStore";
import type { PickItem } from "@/utils/exportPick";
import { importPreviewMessage, importsWorkspace } from "@/services/workspaceImportPlan";
import { SettingsField } from "./SettingsField";
import { WorkspaceImportPreview } from "./WorkspaceImportPreview";
import { IMPORT_WORKSPACES_ANCHOR, settingAnchorProps } from "./settingsAnchors";

import { ICON_SIZE } from "@/components/ui/iconSize";

const WORKSPACE_NOUN = { one: "workspace", many: "workspaces" };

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
        hint="Move saved workspaces between termiHub installs as a JSON file. Tabs of an imported workspace that would run a command wait until you confirm them."
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              icon={<ImportIcon size={ICON_SIZE.sm} />}
              onClick={files.importFile}
              data-testid="import-migration-workspaces-import-btn"
            >
              Import workspaces…
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={<ExportIcon size={ICON_SIZE.sm} />}
              onClick={() => setPicking(true)}
              disabled={workspaces.length === 0}
              data-testid="import-migration-workspaces-export-btn"
            >
              Export workspaces…
            </Button>
          </>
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

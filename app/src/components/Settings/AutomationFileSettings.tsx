import { useCallback, useId, useMemo, useState } from "react";
import { AutomationImportChoiceDialog } from "@/components/Automations/AutomationImportChoiceDialog";
import { AutomationImportDialog } from "@/components/Automations/AutomationImportDialog";
import { useAutomationFiles, type AskExisting } from "@/components/Automations/useAutomationFiles";
import {
  withCalledAutomations,
  type AutomationImport,
  type ExistingChoice,
  type ImportConflict,
} from "@/services/automationFileIo";
import { ExportPickerDialog } from "@/components/ExportImport/ExportPickerDialog";
import type { PickItem } from "@/utils/exportPick";
import { useAppStore } from "@/store/appStore";
import { sidebarShown } from "@/store/slices/uiChromeSlice";
import { FileTransferActions } from "./FileTransferActions";
import { FileTransferHint } from "./FileTransferHint";
import { SettingsField } from "./SettingsField";
import { IMPORT_AUTOMATIONS_ANCHOR, settingAnchorProps } from "./settingsAnchors";

const AUTOMATION_NOUN = { one: "automation", many: "automations" };

/** Why "Export automations…" is off (#9145). */
export const AUTOMATION_EXPORT_EMPTY_HINT = "No automations yet.";

/**
 * Settings → Import & migration → automations (#5818, slice 11). The export
 * opens the shared picker (#8203): ticking an automation ticks the ones it runs.
 */
export function AutomationFileSettings() {
  const automations = useAppStore((s) => s.automations);
  const folders = useAppStore((s) => s.automationFolders);
  const reasonId = useId();
  // Nothing to export: Export is off and says why (#9145).
  const exportBlocked =
    automations.length === 0
      ? {
          id: reasonId,
          text: AUTOMATION_EXPORT_EMPTY_HINT,
          testId: "import-migration-automations-empty",
        }
      : undefined;
  const files = useAutomationFiles();
  const [picking, setPicking] = useState(false);
  const items = useMemo<PickItem[]>(
    () =>
      automations.map((a) => {
        const runs = withCalledAutomations(a, automations).slice(1);
        return {
          id: a.id,
          name: a.name,
          folderId: a.folderId ?? null,
          ...(runs.length > 0
            ? { detail: `Runs ${runs.map((r) => `“${r.name}”`).join(", ")}` }
            : {}),
        };
      }),
    [automations]
  );
  const includes = useCallback(
    (id: string) => {
      const root = automations.find((a) => a.id === id);
      return root
        ? withCalledAutomations(root, automations)
            .slice(1)
            .map((a) => a.id)
        : [];
    },
    [automations]
  );
  const [imported, setImported] = useState<AutomationImport | null>(null);
  // The question what to do with names that exist, open until it is answered (#6224).
  const [asking, setAsking] = useState<{
    conflicts: ImportConflict[];
    answer: (choices: Record<string, ExistingChoice> | null) => void;
  } | null>(null);
  const ask: AskExisting = (conflicts) =>
    new Promise((resolve) =>
      setAsking({
        conflicts,
        answer: (choices) => {
          setAsking(null);
          resolve(choices);
        },
      })
    );

  const showInSidebar = () => {
    setImported(null);
    // Selecting the view that already shows would close the sidebar.
    const { sidebarView, setSidebarView } = useAppStore.getState();
    const sidebarHidden = !sidebarShown(useAppStore.getState());
    if (sidebarView !== "automations" || sidebarHidden) setSidebarView("automations");
  };

  return (
    <section
      className="import-migration__group"
      data-testid="import-migration-automations"
      {...settingAnchorProps(IMPORT_AUTOMATIONS_ANCHOR)}
    >
      <SettingsField
        label="Import / export automations"
        hint={
          <FileTransferHint exportBlocked={exportBlocked}>
            Move automations between termiHub installs as a JSON file. Macro and workflow files of
            older versions can be imported too.
          </FileTransferHint>
        }
        actions={
          <FileTransferActions
            noun="automations"
            onImport={() => files.importFile(setImported, ask)}
            onExport={() => setPicking(true)}
            exportBlocked={exportBlocked}
            importTestId="import-migration-automations-import-btn"
            exportTestId="import-migration-automations-export-btn"
          />
        }
      />
      <ExportPickerDialog
        open={picking}
        onOpenChange={setPicking}
        title="Export automations"
        description="Pick the automations to export. Ticking one also ticks the automations it runs."
        items={items}
        folders={folders}
        includes={includes}
        noun={AUTOMATION_NOUN}
        onExport={files.exportPicked}
        testIdPrefix="automation-export"
      />
      <AutomationImportChoiceDialog
        conflicts={asking?.conflicts ?? null}
        onImport={(choices) => asking?.answer(choices)}
        onCancel={() => asking?.answer(null)}
      />
      <AutomationImportDialog
        result={imported}
        onClose={() => setImported(null)}
        onShow={showInSidebar}
      />
    </section>
  );
}

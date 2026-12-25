import { useCallback, useMemo, useState } from "react";
import { ExportIcon, ImportIcon } from "@/components/ui/transferIcons";
import { Button } from "@/components/ui";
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
import { SettingsField } from "./SettingsField";
import { IMPORT_AUTOMATIONS_ANCHOR, settingAnchorProps } from "./settingsAnchors";

import { ICON_SIZE } from "@/components/ui/iconSize";

const AUTOMATION_NOUN = { one: "automation", many: "automations" };

/**
 * Settings → Import & migration → automations (#5818, slice 11). The export
 * opens the shared picker (#8203): ticking an automation ticks the ones it runs.
 */
export function AutomationFileSettings() {
  const automations = useAppStore((s) => s.automations);
  const folders = useAppStore((s) => s.automationFolders);
  const empty = automations.length === 0;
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
        hint="Move automations between termiHub installs as a JSON file. Macro and workflow files of older versions can be imported too."
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              icon={<ImportIcon size={ICON_SIZE.sm} />}
              onClick={() => files.importFile(setImported, ask)}
              data-testid="import-migration-automations-import-btn"
            >
              Import automations…
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={<ExportIcon size={ICON_SIZE.sm} />}
              onClick={() => setPicking(true)}
              disabled={empty}
              data-testid="import-migration-automations-export-btn"
            >
              Export automations…
            </Button>
          </>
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

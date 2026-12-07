import { useState } from "react";
import { ExportIcon, ImportIcon } from "@/components/ui/transferIcons";
import { Button } from "@/components/ui";
import { AutomationImportChoiceDialog } from "@/components/Automations/AutomationImportChoiceDialog";
import { AutomationImportDialog } from "@/components/Automations/AutomationImportDialog";
import { useAutomationFiles, type AskExisting } from "@/components/Automations/useAutomationFiles";
import type { AutomationImport, ExistingChoice, ImportConflict } from "@/services/automationFileIo";
import { useAppStore } from "@/store/appStore";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { IMPORT_AUTOMATIONS_ANCHOR } from "./settingsAnchors";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Settings → Import & migration → automations (#5818, slice 11). */
export function AutomationFileSettings() {
  const empty = useAppStore((s) => s.automations.length === 0);
  const files = useAutomationFiles();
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
    const { sidebarView, sidebarCollapsed, setSidebarView } = useAppStore.getState();
    if (sidebarView !== "automations" || sidebarCollapsed) setSidebarView("automations");
  };

  return (
    <section
      className="import-migration__group"
      data-testid="import-migration-automations"
      data-settings-anchor={IMPORT_AUTOMATIONS_ANCHOR}
    >
      <SettingsSectionHeading level={4}>Import / export automations</SettingsSectionHeading>
      <p className="settings-panel__description">
        Move automations between termiHub installs as a JSON file. Macro and workflow files of older
        versions can be imported too.
      </p>
      <div className="credential-vault__actions">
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
          onClick={files.exportAll}
          disabled={empty}
          data-testid="import-migration-automations-export-btn"
        >
          Export all automations…
        </Button>
      </div>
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

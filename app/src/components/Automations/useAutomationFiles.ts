import { useCallback } from "react";
import { useAppStore } from "@/store/appStore";
import { useJsonFileExport, useJsonFileImport } from "@/hooks/useJsonFile";
import {
  serializeAutomations,
  withCalledAutomations,
  type AutomationImport,
  type ExistingChoice,
  type ImportConflict,
} from "@/services/automationFileIo";
import { slugify } from "@/utils/slugify";

/** The file actions of automations. */
export interface AutomationFiles {
  /** Export the whole library to one file. */
  exportAll: () => void;
  /** Export one automation, and the ones it runs, to a file. */
  exportOne: (automationId: string) => void;
  /**
   * Import a file of this or an older build, and report what came in. When names
   * of the file are already in the library, `ask` chooses for them before anything
   * is saved (#6224); it resolves `null` to import nothing.
   */
  importFile: (onImported: (result: AutomationImport) => void, ask?: AskExisting) => void;
}

/** What to do with the names of a file that exist; `null` imports nothing. */
export type AskExisting = (
  conflicts: ImportConflict[]
) => Promise<Record<string, ExistingChoice> | null>;

/** Import and export of automations (#5818, slice 11). */
export function useAutomationFiles(): AutomationFiles {
  const automations = useAppStore((s) => s.automations);
  const folders = useAppStore((s) => s.automationFolders);
  const importAutomations = useAppStore((s) => s.importAutomations);
  const automationImportConflicts = useAppStore((s) => s.automationImportConflicts);
  const exportToFile = useJsonFileExport("automations");
  const importFromFile = useJsonFileImport("automations");

  const exportAll = useCallback(() => {
    const count = automations.length;
    void exportToFile({
      defaultPath: "termihub-automations.json",
      content: () => serializeAutomations(automations, { folders, allFolders: true }),
      successMessage: `Exported ${count} automation${count === 1 ? "" : "s"}`,
    });
  }, [automations, folders, exportToFile]);

  const exportOne = useCallback(
    (automationId: string) => {
      const automation = automations.find((a) => a.id === automationId);
      if (!automation) return;
      const exported = withCalledAutomations(automation, automations);
      const called = exported.length - 1;
      const extra =
        called === 0
          ? ""
          : ` and the ${called === 1 ? "automation" : `${called} automations`} it runs`;
      void exportToFile({
        defaultPath: `termihub-automation-${slugify(automation.name, "automation")}.json`,
        content: () => serializeAutomations(exported, { folders }),
        successMessage: `Exported “${automation.name}”${extra}`,
      });
    },
    [automations, folders, exportToFile]
  );

  const importFile = useCallback(
    (onImported: (result: AutomationImport) => void, ask?: AskExisting) => {
      void importFromFile(async (json) => {
        const conflicts = automationImportConflicts(json);
        const choices = conflicts.length > 0 && ask ? await ask(conflicts) : {};
        if (choices === null) return;
        onImported(await importAutomations(json, choices));
      });
    },
    [importFromFile, importAutomations, automationImportConflicts]
  );

  return { exportAll, exportOne, importFile };
}

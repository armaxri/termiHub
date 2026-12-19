import { useCallback } from "react";
import { useAppStore } from "@/store/appStore";
import { useJsonFileExport, useJsonFileImport } from "@/hooks/useJsonFile";
import {
  serializeAutomations,
  type AutomationImport,
  type ExistingChoice,
  type ImportConflict,
} from "@/services/automationFileIo";

/** The file actions of automations. */
export interface AutomationFiles {
  /**
   * Export to one file the automations of `picked` (#8203, the Settings export
   * picker), or the whole library with every folder when it is `null`.
   */
  exportPicked: (picked: readonly string[] | null) => void;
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

  const exportPicked = useCallback(
    (picked: readonly string[] | null) => {
      // A pick writes only the folders its automations are in (as paths).
      const exported =
        picked === null ? automations : automations.filter((a) => picked.includes(a.id));
      const count = exported.length;
      void exportToFile({
        defaultPath: "termihub-automations.json",
        content: () => serializeAutomations(exported, { folders, allFolders: picked === null }),
        successMessage: `Exported ${count} automation${count === 1 ? "" : "s"}`,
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

  return { exportPicked, importFile };
}

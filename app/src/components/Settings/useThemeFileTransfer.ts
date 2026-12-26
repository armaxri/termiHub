import { useCallback } from "react";
import { open, save } from "@/services/nativeDialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { saveExportFile } from "@/services/api";
import type { AppSettings } from "@/types/connection";
import { toast } from "@/components/ui";
import {
  customThemeId,
  customThemeSetting,
  dedupeThemeName,
  findCustomTheme,
  parseThemeFile,
  serializeTheme,
  themeFileName,
} from "@/themes";
import type { ThemeDefinition, ThemeImportResult } from "@/themes";
import { quoteName } from "@/utils/joinWords";
import { showUndoToast } from "@/utils/undoableDelete";
import { undoThemeImport } from "./restoreTheme";

/** What {@link useThemeFileTransfer} hands to the page that shows the buttons. */
export interface ThemeFileTransfer {
  /** The custom theme in use, which Export saves; undefined for a built-in theme. */
  selectedCustom: ThemeDefinition | undefined;
  /** Save the custom theme in use to a JSON file; does nothing for a built-in one. */
  exportTheme: () => Promise<void>;
  /** Pick a theme file, add it to the custom themes and switch to it, with Undo. */
  importTheme: () => Promise<void>;
}

/**
 * Theme file export and import (#8914): one implementation for Settings ▸
 * Appearance and Settings ▸ Import & migration, so both places behave the
 * same. A cancelled file dialog does nothing; a failure shows a toast.
 */
export function useThemeFileTransfer(
  settings: AppSettings,
  onChange: (settings: AppSettings) => void
): ThemeFileTransfer {
  const customThemes = settings.customThemes ?? [];
  const selectedCustomId = customThemeId(settings.theme);
  const selectedCustom = selectedCustomId
    ? findCustomTheme(customThemes, selectedCustomId)
    : undefined;

  const exportTheme = useCallback(async () => {
    if (!selectedCustom) return;
    try {
      const filePath = await save({
        title: "Export theme",
        defaultPath: themeFileName(selectedCustom.name),
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!filePath) return; // dialog cancelled
      // Atomic and verified (#7687): a failed save keeps the file that was there.
      await saveExportFile(filePath, serializeTheme(selectedCustom), { private: false });
      // toast-policy: no-in-place-surface — the export is a file on disk
      toast.success(`Theme ${quoteName(selectedCustom.name)} exported`);
    } catch (err) {
      toast.failure({ title: `Couldn't export theme`, reason: err });
    }
  }, [selectedCustom]);

  const importTheme = useCallback(async () => {
    let filePath: string | string[] | null;
    try {
      filePath = await open({
        multiple: false,
        title: "Import theme",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
    } catch {
      return; // dialog cancelled / unavailable
    }
    if (!filePath || Array.isArray(filePath)) return;

    let text: string;
    try {
      text = await readTextFile(filePath);
    } catch (err) {
      toast.failure({ title: `Couldn't read theme file`, reason: err });
      return;
    }

    let result: ThemeImportResult;
    try {
      result = parseThemeFile(text);
    } catch (err) {
      toast.failure({ title: "Couldn't import the theme", reason: err });
      return;
    }

    // Regenerate id-free name collisions with a "(2)" suffix (the
    // import-rename behavior), then add and select the new theme.
    const existing = settings.customThemes ?? [];
    const previousSelection = settings.theme;
    const name = dedupeThemeName(result.theme.name, existing);
    const imported: ThemeDefinition = { ...result.theme, name };
    onChange({
      ...settings,
      customThemes: [...existing, imported],
      theme: customThemeSetting(imported.id),
    });
    // The standard Undo (#8989), like every other import and reset in
    // Settings: it removes the imported theme and re-selects the previous one.
    showUndoToast(`Theme ${quoteName(name)} imported and applied`, {
      testId: "theme-import-undo-toast",
      description: result.hadInvalidColors
        ? "Some colors were invalid and fell back to the base theme's defaults."
        : undefined,
      onUndo: () => undoThemeImport(imported.id, previousSelection),
    });
  }, [settings, onChange]);

  return { selectedCustom, exportTheme, importTheme };
}

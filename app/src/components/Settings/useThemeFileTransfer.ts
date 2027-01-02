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
  parseThemesFile,
  serializeThemes,
  themesFileName,
} from "@/themes";
import type { ThemeDefinition, ThemesImportResult } from "@/themes";
import { quoteName } from "@/utils/joinWords";
import { savedFileName, toastSavedFile } from "@/utils/savedFileToast";
import { showUndoToast } from "@/utils/undoableDelete";
import { undoThemeImport } from "./restoreTheme";

const NO_THEMES: ThemeDefinition[] = [];

/** What {@link useThemeFileTransfer} hands to the page that shows the buttons. */
export interface ThemeFileTransfer {
  /** The custom theme in use, ticked first in the export picker; undefined for a built-in theme. */
  selectedCustom: ThemeDefinition | undefined;
  /** Every custom theme, in stored order: what the export picker lists (#9198). */
  customThemes: readonly ThemeDefinition[];
  /**
   * Save custom themes to one JSON file (#9198): `null` for all of them, else
   * the picked ids. Does nothing when that leaves no theme.
   */
  exportThemes: (picked: readonly string[] | null) => Promise<void>;
  /** Pick a theme file, add its themes and switch to the first, with Undo. */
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
  const customThemes = settings.customThemes ?? NO_THEMES;
  const selectedCustomId = customThemeId(settings.theme);
  const selectedCustom = selectedCustomId
    ? findCustomTheme(customThemes, selectedCustomId)
    : undefined;

  const exportThemes = useCallback(
    async (picked: readonly string[] | null) => {
      const themes =
        picked === null ? customThemes : customThemes.filter((t) => picked.includes(t.id));
      if (themes.length === 0) return;
      const one = themes.length === 1;
      try {
        const filePath = await save({
          title: one ? "Export theme" : "Export themes",
          defaultPath: themesFileName(themes),
          filters: [{ name: "JSON", extensions: ["json"] }],
        });
        if (!filePath) return; // dialog cancelled
        // Atomic and verified (#7687): a failed save keeps the file that was there.
        await saveExportFile(filePath, serializeThemes(themes), { private: false });
        const what = one ? `the theme ${quoteName(themes[0].name)}` : `${themes.length} themes`;
        toastSavedFile({
          title: `Exported ${what} to ${savedFileName(filePath)}`,
          path: filePath,
          testId: "theme-export-saved",
        });
      } catch (err) {
        toast.failure({
          title: one ? `Couldn't export theme` : `Couldn't export themes`,
          reason: err,
        });
      }
    },
    [customThemes]
  );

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

    let result: ThemesImportResult;
    try {
      result = parseThemesFile(text);
    } catch (err) {
      toast.failure({ title: "Couldn't import the theme", reason: err });
      return;
    }

    // Regenerate id-free name collisions with a "(2)" suffix (the
    // import-rename behavior), also between the file's own themes, then add
    // them all and select the first.
    const existing = settings.customThemes ?? [];
    const previousSelection = settings.theme;
    const imported: ThemeDefinition[] = [];
    for (const theme of result.themes) {
      imported.push({ ...theme, name: dedupeThemeName(theme.name, [...existing, ...imported]) });
    }
    const applied = imported[0];
    onChange({
      ...settings,
      customThemes: [...existing, ...imported],
      theme: customThemeSetting(applied.id),
    });
    // The standard Undo (#8989), like every other import and reset in
    // Settings: it removes the imported themes and re-selects the previous one.
    const others = imported.length - 1;
    showUndoToast(
      others === 0
        ? `Theme ${quoteName(applied.name)} imported and applied`
        : `${imported.length} themes imported, ${quoteName(applied.name)} applied`,
      {
        testId: "theme-import-undo-toast",
        description: result.hadInvalidColors
          ? "Some colors were invalid and fell back to the base theme's defaults."
          : undefined,
        onUndo: () =>
          undoThemeImport(
            imported.map((t) => t.id),
            previousSelection
          ),
      }
    );
  }, [settings, onChange]);

  return { selectedCustom, customThemes, exportThemes, importTheme };
}

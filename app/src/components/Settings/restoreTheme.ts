import { useAppStore } from "@/store/appStore";
import { customThemeSetting } from "@/themes";
import type { ThemeDefinition } from "@/themes";
import type { AppSettings } from "@/types/connection";

type ThemeSelection = AppSettings["theme"];

/**
 * Undo a custom-theme delete (#5158): put `theme` back at its original
 * position and, when the theme selection is still the fallback the delete
 * chose, re-select the theme it had before. Reads the latest settings, so an
 * unrelated edit made inside the undo window is kept; the Settings screen may
 * be closed by the time Undo is pressed, so this persists through the store.
 */
export function restoreTheme(
  theme: ThemeDefinition,
  index: number,
  previousSelection: ThemeSelection,
  fallbackSelection: ThemeSelection
): void {
  void useAppStore.getState().updateSettingsWith((current) => {
    const themes = (current.customThemes ?? []).filter((t) => t.id !== theme.id);
    const at = index < 0 ? themes.length : Math.min(index, themes.length);
    themes.splice(at, 0, theme);
    const selection = current.theme === fallbackSelection ? previousSelection : current.theme;
    return { ...current, customThemes: themes, theme: selection };
  });
}

/**
 * Undo a theme import (#8989): remove the imported theme and, when it is still
 * the selected one, re-select the theme in use before the import. A theme that
 * was already there stays: an import always adds a new theme (a colliding name
 * gets a "(2)" suffix), so only `importedId` goes. Reads the latest settings,
 * so an unrelated edit made inside the undo window is kept.
 */
export function undoThemeImport(importedId: string, previousSelection: ThemeSelection): void {
  void useAppStore.getState().updateSettingsWith((current) => {
    const imported = customThemeSetting(importedId);
    return {
      ...current,
      customThemes: (current.customThemes ?? []).filter((t) => t.id !== importedId),
      theme: current.theme === imported ? previousSelection : current.theme,
    };
  });
}

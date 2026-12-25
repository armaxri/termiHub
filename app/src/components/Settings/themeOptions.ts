/**
 * The one list of selectable themes (#6680), shared by Settings ▸ Appearance
 * and the workspace editor's theme override: built-in (including the high
 * contrast pair), the user's custom themes, then themes from active theme
 * plugins (#1996).
 */

import type { SelectOption } from "@/components/ui";
import { customThemeSetting } from "@/themes/customThemes";
import type { ThemeDefinition } from "@/themes/types";

/** Built-in theme options, in display order: System first (#8720). */
export const BUILTIN_THEME_OPTIONS: readonly SelectOption[] = [
  // First, and says what it switches between: it follows the OS (#8720).
  { value: "system", label: "System (dark or light)" },
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
  // eslint-disable-next-line copy/copy-style -- "Solarized Dark" is the theme's name
  { value: "solarized-dark", label: "Solarized Dark" },
  // eslint-disable-next-line copy/copy-style -- "Solarized Light" is the theme's name
  { value: "solarized-light", label: "Solarized Light" },
  { value: "high-contrast-dark", label: "High contrast dark" },
  { value: "high-contrast-light", label: "High contrast light" },
];

/** One selectable theme. */
export interface ThemeOption {
  /** The theme setting value (built-in id, `custom:<id>` or plugin theme id). */
  value: string;
  /** The name shown in the list. */
  label: string;
  /** Whether a theme plugin contributes this theme. */
  plugin: boolean;
}

/** Every selectable theme: built-in, then custom, then plugin themes. */
export function buildThemeOptions(
  customThemes: readonly ThemeDefinition[] = [],
  pluginThemes: readonly ThemeDefinition[] = []
): ThemeOption[] {
  return [
    ...BUILTIN_THEME_OPTIONS.map((o) => ({ value: o.value, label: o.label, plugin: false })),
    ...customThemes.map((t) => ({ value: customThemeSetting(t.id), label: t.name, plugin: false })),
    ...pluginThemes.map((t) => ({ value: t.id, label: t.name, plugin: true })),
  ];
}

/**
 * The display name of a theme setting, for an "inherited from global" hint.
 * An unset setting is Dark (the app default); an unknown one (a deleted custom
 * theme, a disabled plugin) falls back to Dark too, as the theme engine does.
 */
export function themeLabel(
  setting: string | undefined,
  customThemes: readonly ThemeDefinition[] = [],
  pluginThemes: readonly ThemeDefinition[] = []
): string {
  const value = setting ?? "dark";
  const option = buildThemeOptions(customThemes, pluginThemes).find((o) => o.value === value);
  return option?.label ?? "Dark";
}

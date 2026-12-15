import type { ThemeDefinition } from "./types";
import { BASE_THEME_ORDER } from "./customThemes";

/**
 * The page's startup theme (#7229).
 *
 * Before `app/index.html` renders, a boot script (`boot_theme_script` in
 * `app/src-tauri/src/window/chrome.rs`) paints the page in the theme it last
 * applied, which this module keeps in `localStorage`. Before the first apply
 * (a new profile, or the first start after an upgrade) the script uses the
 * saved theme the backend hands it instead; a brand-new profile's is System.
 * `main.tsx` then applies the whole built-in theme before React renders, so a
 * light system never flashes dark.
 */

/** `localStorage` key of the last applied theme (`BOOT_THEME_STORAGE_KEY` in chrome.rs). */
export const BOOT_THEME_STORAGE_KEY = "termihub.bootTheme";

/**
 * The startup theme, as the boot script reads it.
 *
 * - `setting` names System or a built-in theme the frontend can apply early.
 * - `background` / `scheme` paint the page before any theme is applied.
 */
export interface BootThemeHint {
  setting?: string;
  background?: string;
  scheme?: "dark" | "light";
}

declare global {
  interface Window {
    /** The startup theme the boot script resolved (#7229). */
    __TERMIHUB_BOOT_THEME__?: BootThemeHint;
  }
}

const BUILTIN_IDS: ReadonlySet<string> = new Set(BASE_THEME_ORDER.map((t) => t.id));

/**
 * The startup theme for an applied theme `setting` that resolved to `theme`.
 * An unset setting is Dark; a custom or plugin theme keeps only its colours,
 * since its palette is not available before the app loads.
 */
export function bootThemeHint(setting: string | undefined, theme: ThemeDefinition): BootThemeHint {
  if (setting === "system") return { setting: "system" };
  const hint: BootThemeHint = { background: theme.colors.bgPrimary, scheme: theme.colorScheme };
  const builtin = setting === undefined ? "dark" : BUILTIN_IDS.has(setting) ? setting : undefined;
  return builtin ? { setting: builtin, ...hint } : hint;
}

/** Remember the applied theme for the next window or start. Never throws. */
export function rememberBootTheme(setting: string | undefined, theme: ThemeDefinition): void {
  try {
    window.localStorage.setItem(
      BOOT_THEME_STORAGE_KEY,
      JSON.stringify(bootThemeHint(setting, theme))
    );
  } catch {
    // Storage blocked or full: the next start falls back to the saved theme.
  }
}

/**
 * The startup theme: the boot script's, or (without one, e.g. a plain browser)
 * the remembered one. `null` when neither exists.
 */
export function readBootTheme(): BootThemeHint | null {
  if (typeof window === "undefined") return null;
  const fromScript = window.__TERMIHUB_BOOT_THEME__;
  if (fromScript && typeof fromScript === "object") return fromScript;
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(BOOT_THEME_STORAGE_KEY) ?? "null"
    );
    return parsed && typeof parsed === "object" ? (parsed as BootThemeHint) : null;
  } catch {
    return null;
  }
}

/**
 * The theme setting to apply before React renders: System or a built-in theme.
 * `undefined` for a custom or plugin theme, or no startup theme, which wait for
 * the settings (the boot script has already painted their background).
 */
export function earlyThemeSetting(hint: BootThemeHint | null): string | undefined {
  const setting = hint?.setting;
  if (setting === "system") return setting;
  return setting !== undefined && BUILTIN_IDS.has(setting) ? setting : undefined;
}

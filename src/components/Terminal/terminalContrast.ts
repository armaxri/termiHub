import { useSyncExternalStore } from "react";
// Imported from the engine module (not the `@/themes` barrel) on purpose: the
// Terminal component tests stub the barrel with only a few functions.
import { getCurrentTheme, onThemeChange } from "@/themes/engine";

/**
 * Minimum contrast every terminal glyph keeps against its own cell background
 * (#5191, #5309).
 *
 * Passed to xterm.js as `minimumContrastRatio`. xterm adjusts only the
 * foreground colour of a cell, at render time, and only when that cell's
 * foreground/background pair falls below the ratio. Both the WebGL renderer and
 * the DOM fallback honour it. Powerline and box-drawing glyphs are exempt by
 * design, and dim text is held to half the ratio.
 *
 * Why render time and not the palette: the ANSI palette paints both foreground
 * and background cells. Lifting `ansiBlack` to 3:1 in the palette (#5274) also
 * turned every ANSI-black *background* grey, so powerline/Agnoster segments and
 * TUI panels no longer blended into the terminal (#5309). The palette therefore
 * stays canonical, and readability is enforced per cell here.
 *
 * 3:1 is the WCAG 1.4.11 / large-text floor #5191 chose. It leaves any theme
 * colour that already passes untouched, so a user's or a plugin's theme renders
 * exactly as authored wherever it is readable.
 */
export const TERMINAL_MIN_CONTRAST_RATIO = 3;

/**
 * The stronger floor for Settings ▸ Accessibility ▸ Stronger terminal contrast
 * (#6550): 7:1, the WCAG 1.4.6 enhanced (AAA) ratio for normal text.
 */
export const TERMINAL_STRONG_CONTRAST_RATIO = 7;

/**
 * The `minimumContrastRatio` a terminal uses: 7:1 when Settings ▸
 * Accessibility ▸ Stronger terminal contrast is on (#6550), or when the active
 * theme is a high-contrast one (`ThemeDefinition.highContrast`, #6569) whatever
 * the setting says (#6636); 3:1 otherwise. A high-contrast theme tunes its ANSI
 * palette to 7:1 against the terminal background, but text a program draws on a
 * coloured cell is only held to this per-cell floor, so the theme needs the
 * stronger floor to be stronger there too.
 */
export function terminalMinContrastRatio(
  stronger: boolean | undefined,
  highContrastTheme: boolean | undefined = false
): number {
  return stronger || highContrastTheme
    ? TERMINAL_STRONG_CONTRAST_RATIO
    : TERMINAL_MIN_CONTRAST_RATIO;
}

/** Whether the theme applied right now is a high-contrast theme (#6569). */
export function isHighContrastThemeActive(): boolean {
  return getCurrentTheme().highContrast === true;
}

/**
 * {@link isHighContrastThemeActive}, re-rendering when it flips: a settings or
 * workspace theme switch, a theme-editor preview, or an OS colour-scheme change.
 */
export function useHighContrastThemeActive(): boolean {
  return useSyncExternalStore(onThemeChange, isHighContrastThemeActive);
}

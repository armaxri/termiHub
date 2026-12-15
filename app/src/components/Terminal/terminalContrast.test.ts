/**
 * #6636: the terminal's effective `minimumContrastRatio` per theme and
 * Stronger terminal contrast state. A high-contrast theme (#6569) implies the
 * 7:1 floor by itself; every other theme follows the setting (#6550).
 */
import { afterEach, describe, expect, it } from "vitest";
import { applyTheme, previewTheme, resolveTheme } from "@/themes/engine";
import type { ThemeDefinition } from "@/themes/types";
import {
  TERMINAL_MIN_CONTRAST_RATIO,
  TERMINAL_STRONG_CONTRAST_RATIO,
  isHighContrastThemeActive,
  terminalMinContrastRatio,
} from "./terminalContrast";

const BUILT_IN_THEMES = [
  ["dark", false],
  ["light", false],
  ["solarized-dark", false],
  ["solarized-light", false],
  ["high-contrast-dark", true],
  ["high-contrast-light", true],
] as const;

/** The floor a terminal gets with `setting` applied and the toggle at `stronger`. */
function effectiveRatio(setting: string, stronger: boolean | undefined): number {
  applyTheme(setting);
  return terminalMinContrastRatio(stronger, isHighContrastThemeActive());
}

afterEach(() => applyTheme("dark"));

describe("terminalMinContrastRatio (#6550, #6636)", () => {
  it("is 3:1 with neither the setting nor a high-contrast theme", () => {
    expect(terminalMinContrastRatio(false, false)).toBe(TERMINAL_MIN_CONTRAST_RATIO);
    expect(terminalMinContrastRatio(undefined)).toBe(3);
  });

  it("is 7:1 with the setting, a high-contrast theme, or both", () => {
    expect(terminalMinContrastRatio(true, false)).toBe(TERMINAL_STRONG_CONTRAST_RATIO);
    expect(terminalMinContrastRatio(false, true)).toBe(7);
    expect(terminalMinContrastRatio(undefined, true)).toBe(7);
    expect(terminalMinContrastRatio(true, true)).toBe(7);
  });
});

describe("effective terminal floor per built-in theme (#6636)", () => {
  it.each(BUILT_IN_THEMES)("%s is flagged highContrast=%s", (setting, highContrast) => {
    expect(resolveTheme(setting).highContrast === true).toBe(highContrast);
  });

  it.each(BUILT_IN_THEMES)("%s with Stronger terminal contrast off", (setting, highContrast) => {
    expect(effectiveRatio(setting, false)).toBe(highContrast ? 7 : 3);
    expect(effectiveRatio(setting, undefined)).toBe(highContrast ? 7 : 3);
  });

  it.each(BUILT_IN_THEMES)("%s with Stronger terminal contrast on", (setting) => {
    expect(effectiveRatio(setting, true)).toBe(7);
  });

  it("drops back to 3:1 when switching from a high-contrast theme to Dark", () => {
    expect(effectiveRatio("high-contrast-light", false)).toBe(7);
    expect(effectiveRatio("dark", false)).toBe(3);
  });

  it("a custom theme based on a high-contrast theme follows the setting", () => {
    // Custom themes do not carry the highContrast flag (no high-contrast chrome).
    previewTheme({
      id: "mine",
      name: "Mine",
      colorScheme: "dark",
      baseTheme: "high-contrast-dark",
      colors: {} as ThemeDefinition["colors"],
    });
    expect(isHighContrastThemeActive()).toBe(false);
    expect(terminalMinContrastRatio(false, isHighContrastThemeActive())).toBe(3);
  });
});

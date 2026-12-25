import { describe, it, expect } from "vitest";
import { contrastRatio } from "@/themes/contrast";
import { darkTheme } from "@/themes/dark";
import { lightTheme } from "@/themes/light";
import { solarizedDarkTheme } from "@/themes/solarized-dark";
import { solarizedLightTheme } from "@/themes/solarized-light";
import { highContrastDarkTheme } from "@/themes/high-contrast-dark";
import { highContrastLightTheme } from "@/themes/high-contrast-light";
import type { ThemeDefinition } from "@/themes/types";
import { AAA_NORMAL_TEXT, terminalSearchColors } from "./terminalSearchColors";

/**
 * Find-in-terminal match colours (#8493): the current match is its own,
 * strongest mark, never the selection's look, and the text on every match
 * stays readable (4.5:1, 7:1 under high contrast) in every built-in theme.
 */

const BUILT_IN_THEMES = [
  darkTheme,
  lightTheme,
  solarizedDarkTheme,
  solarizedLightTheme,
  highContrastDarkTheme,
  highContrastLightTheme,
];

/** The selection colour flattened onto the terminal background, as `#rrggbb`. */
function flatSelection(theme: ThemeDefinition): string {
  const m = /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(
    theme.colors.terminalSelection
  );
  if (!m) return theme.colors.terminalSelection;
  const alpha = m[4] === undefined ? 1 : Number(m[4]);
  const bgInt = parseInt(theme.colors.terminalBg.slice(1, 7), 16);
  const bg = [(bgInt >> 16) & 0xff, (bgInt >> 8) & 0xff, bgInt & 0xff];
  const rgb = [1, 2, 3].map((i, k) => Math.round(bg[k] + (Number(m[i]) - bg[k]) * alpha));
  return `#${rgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

describe("terminalSearchColors", () => {
  for (const theme of BUILT_IN_THEMES) {
    describe(theme.id, () => {
      const colors = terminalSearchColors(theme);
      const min = theme.highContrast ? AAA_NORMAL_TEXT : 4.5;

      it("returns solid #rrggbb colours only (an xterm decoration requirement)", () => {
        for (const [key, value] of Object.entries(colors)) {
          if (key === "minContrast" || key === "matchTintShare" || value === undefined) continue;
          expect(value, key).toMatch(/^#[0-9a-f]{6}$/);
        }
      });

      it(`keeps the current match's text at ${min}:1 or more`, () => {
        expect(colors.minContrast).toBe(min);
        expect(
          contrastRatio(colors.activeMatchForeground, colors.activeMatchBackground)
        ).toBeGreaterThanOrEqual(min);
      });

      it(`keeps the terminal text on the other matches at ${min}:1 or more`, () => {
        // Outline only when no tint holds the target (the theme's own text sits near it).
        if (colors.matchBackground === undefined) {
          expect(colors.matchBorder).toBe(colors.activeMatchBackground);
          return;
        }
        expect(
          contrastRatio(theme.colors.terminalFg, colors.matchBackground)
        ).toBeGreaterThanOrEqual(min);
      });

      it("draws the current match stronger than the other matches", () => {
        const bg = theme.colors.terminalBg;
        expect(contrastRatio(colors.activeMatchBackground, bg)).toBeGreaterThan(
          contrastRatio(colors.matchBackground ?? bg, bg)
        );
        expect(colors.activeMatchBorder).not.toBe(colors.matchBorder);
      });

      it("never paints the current match in the selection's colour", () => {
        const selection = flatSelection(theme);
        expect(colors.activeMatchBackground).not.toBe(selection);
        expect(colors.matchBackground).not.toBe(selection);
        expect(colors.activeMatchBackground).not.toBe(theme.colors.accentColor);
      });

      it("tints the other matches visibly off the terminal background", () => {
        expect(colors.matchBackground).not.toBe(theme.colors.terminalBg.toLowerCase());
      });

      if (["dark", "light", "high-contrast-dark", "high-contrast-light"].includes(theme.id)) {
        it("gives the other matches a fill", () => {
          expect(colors.matchBackground).toBeDefined();
        });
      }
    });
  }

  it("falls back to readable colours for a custom theme with non-hex tokens", () => {
    const theme: ThemeDefinition = {
      ...darkTheme,
      id: "custom",
      colors: { ...darkTheme.colors, colorWarning: "rgb(1,2,3)", terminalFg: "white" },
    };
    const colors = terminalSearchColors(theme);
    expect(colors.activeMatchBackground).toBe(darkTheme.colors.ansiYellow.toLowerCase());
    expect(
      contrastRatio(colors.activeMatchForeground, colors.activeMatchBackground)
    ).toBeGreaterThanOrEqual(4.5);
  });
});

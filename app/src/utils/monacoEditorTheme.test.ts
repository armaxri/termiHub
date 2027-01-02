import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { contrastRatio, mixHex } from "@/themes/contrast";
import { darkTheme } from "@/themes/dark";
import { lightTheme } from "@/themes/light";
import { solarizedDarkTheme } from "@/themes/solarized-dark";
import { solarizedLightTheme } from "@/themes/solarized-light";
import { highContrastDarkTheme } from "@/themes/high-contrast-dark";
import { highContrastLightTheme } from "@/themes/high-contrast-light";
import type { ThemeDefinition } from "@/themes/types";
import { terminalSearchColors } from "@/components/Terminal/terminalSearchColors";
import { getMonacoBase, monacoThemeColors } from "./monacoEditorTheme";

/**
 * Editor find in every theme, and the High contrast themes in particular
 * (#8579): the editor takes the terminal find's colours, runs on Monaco's high
 * contrast base under a high contrast theme, outlines the find widget, and
 * keeps the text on the current match at 7:1 (4.5:1 outside high contrast).
 */

const BUILT_IN_THEMES: ThemeDefinition[] = [
  darkTheme,
  lightTheme,
  solarizedDarkTheme,
  solarizedLightTheme,
  highContrastDarkTheme,
  highContrastLightTheme,
];

/** `#rrggbbaa` composited over the solid `#rrggbb` background. */
function flatten(rgba: string, bg: string): string {
  const alpha = parseInt(rgba.slice(7, 9), 16) / 255;
  return mixHex(bg, rgba.slice(0, 7), alpha);
}

describe("getMonacoBase", () => {
  it("runs the High contrast themes on Monaco's high contrast bases", () => {
    expect(getMonacoBase(highContrastDarkTheme)).toBe("hc-black");
    expect(getMonacoBase(highContrastLightTheme)).toBe("hc-light");
  });

  it("keeps the ordinary bases for the other themes", () => {
    expect(getMonacoBase(darkTheme)).toBe("vs-dark");
    expect(getMonacoBase(solarizedDarkTheme)).toBe("vs-dark");
    expect(getMonacoBase(lightTheme)).toBe("vs");
    expect(getMonacoBase(solarizedLightTheme)).toBe("vs");
  });
});

describe("monacoThemeColors", () => {
  for (const theme of BUILT_IN_THEMES) {
    describe(theme.id, () => {
      const colors = monacoThemeColors(theme);
      const find = terminalSearchColors(theme);
      const min = theme.highContrast ? 7 : 4.5;
      const bg = theme.colors.terminalBg;

      it("uses the terminal find's colours for the current match", () => {
        expect(colors["editor.findMatchBackground"]).toBe(find.activeMatchBackground);
        expect(colors["editor.findMatchHighlightForeground"]).toBe(find.activeMatchForeground);
        expect(colors["editor.findMatchBorder"]).toBe(find.activeMatchBorder);
      });

      it(`keeps the current match's text at ${min}:1 or more`, () => {
        expect(
          contrastRatio(
            colors["editor.findMatchHighlightForeground"],
            colors["editor.findMatchBackground"]
          )
        ).toBeGreaterThanOrEqual(min);
      });

      it("outlines the current match at 3:1 or more against the editor", () => {
        expect(contrastRatio(colors["editor.findMatchBorder"], bg)).toBeGreaterThanOrEqual(3);
      });

      it("paints the other matches as the terminal's tint, translucent", () => {
        const fill = colors["editor.findMatchHighlightBackground"];
        expect(fill).toMatch(/^#[0-9a-f]{8}$/);
        if (find.matchBackground === undefined) {
          expect(fill.slice(7)).toBe("00");
        } else {
          // Within a rounding step of the terminal's solid tint.
          expect(contrastRatio(flatten(fill, bg), find.matchBackground)).toBeLessThan(1.02);
          expect(contrastRatio(theme.colors.terminalFg, flatten(fill, bg))).toBeGreaterThanOrEqual(
            min
          );
        }
        expect(colors["editor.findMatchHighlightBorder"]).toBe(find.matchBorder);
      });

      it("never sets the other matches' text colour (Monaco's swapped key)", () => {
        expect(colors["editor.findMatchForeground"]).toBeUndefined();
      });

      it("gives the find widget the terminal find bar's surface and border", () => {
        expect(colors["editorWidget.background"]).toBe(theme.colors.bgSecondary);
        expect(colors["widget.border"]).toBe(theme.colors.borderPrimary);
      });

      it("gives the find widget's option toggles the terminal find bar's pressed toggle", () => {
        // A pressed terminal toggle is a `secondary` Button (ui.css): the
        // tertiary surface, the primary text and the secondary-button border;
        // any toggle under the pointer takes the hover surface (#10308).
        expect(colors["inputOption.activeBackground"]).toBe(theme.colors.bgTertiary);
        expect(colors["inputOption.activeForeground"]).toBe(theme.colors.textPrimary);
        expect(colors["inputOption.activeBorder"]).toBe(
          theme.controls?.secondaryButtonBorder ?? theme.colors.borderPrimary
        );
        expect(colors["inputOption.hoverBackground"]).toBe(theme.colors.bgHover);
      });

      if (theme.highContrast) {
        it("outlines the find widget at 3:1 or more with the theme's border token", () => {
          expect(colors.contrastBorder).toBe(theme.colors.borderPrimary);
          expect(colors.contrastActiveBorder).toBe(theme.colors.focusBorder);
          expect(
            contrastRatio(colors.contrastBorder, colors["editorWidget.background"])
          ).toBeGreaterThanOrEqual(3);
        });
      } else {
        it("leaves Monaco's high contrast borders unset", () => {
          expect(colors.contrastBorder).toBeUndefined();
        });
      }
    });
  }

  it("drops widget tokens Monaco cannot parse", () => {
    const theme: ThemeDefinition = {
      ...darkTheme,
      colors: { ...darkTheme.colors, bgSecondary: "rgb(1, 2, 3)" },
    };
    expect(monacoThemeColors(theme)["editorWidget.background"]).toBeUndefined();
  });
});

describe("Monaco's find foreground keys (pinned, #8579)", () => {
  // monacoThemeColors sets the current match's text through
  // editor.findMatchHighlightForeground because Monaco applies that key to
  // .currentFindMatchInline. If an upgrade fixes the swap, this fails and the
  // mapping in monacoEditorTheme.ts must swap back.
  const findWidget = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../node_modules/monaco-editor/esm/vs/editor/contrib/find/browser/findWidget.js"
    ),
    "utf8"
  );

  it("colours the current match from editor.findMatchHighlightForeground", () => {
    expect(findWidget).toMatch(
      /theme\.getColor\(editorFindMatchHighlightForeground\);\s*if \(findMatchHighlightForeground\) \{\s*collector\.addRule\(`\.monaco-editor \.currentFindMatchInline \{ color: \$\{findMatchHighlightForeground\}/
    );
  });
});

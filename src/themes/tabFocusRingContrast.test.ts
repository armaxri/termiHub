import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { darkTheme } from "./dark";
import { lightTheme } from "./light";
import { solarizedDarkTheme } from "./solarized-dark";
import { solarizedLightTheme } from "./solarized-light";
import { highContrastDarkTheme } from "./high-contrast-dark";
import { highContrastLightTheme } from "./high-contrast-light";
import { contrastRatio } from "./contrast";

/**
 * Tab focus ring (#6635). The ring is drawn inside the tab (an outline with a
 * negative offset), so the strip's overflow cannot clip it. Drawn there, it
 * sits on the tab's own surface (inactive `--tab-bg`, active
 * `--tab-active-bg`, hovered `--bg-hover`) and its outer edge meets the strip
 * (`--tab-bg`). WCAG 2.2 SC 1.4.11 asks 3:1 against each of them, in every
 * built-in theme.
 */
const UI_COMPONENT_MIN = 3;

const THEMES = [
  darkTheme,
  lightTheme,
  solarizedDarkTheme,
  solarizedLightTheme,
  highContrastDarkTheme,
  highContrastLightTheme,
];

describe("tab focus ring contrast (WCAG 2.2 1.4.11)", () => {
  for (const theme of THEMES) {
    const ring = theme.colors.focusBorder;
    for (const surface of ["tabBg", "tabActiveBg", "bgHover"] as const) {
      const bg = theme.colors[surface];
      it(`${theme.id} focusBorder (${ring}) reaches 3:1 on ${surface} (${bg})`, () => {
        expect(contrastRatio(ring, bg)).toBeGreaterThanOrEqual(UI_COMPONENT_MIN);
      });
    }
  }
});

describe("tab focus ring is drawn inside the tab (#6635)", () => {
  const css = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../components/Terminal/TabBar.css"),
    "utf8"
  );
  const rule = css.match(/\.tab:focus-visible\s*\{([^}]*)\}/)?.[1] ?? "";

  it("uses an outline pulled in by its own width, not an outer shadow", () => {
    expect(rule).toMatch(/outline:\s*var\(--focus-ring-width\) solid var\(--focus-border\)/);
    expect(rule).toMatch(/outline-offset:\s*calc\(-1 \* var\(--focus-ring-width\)\)/);
    expect(rule).not.toMatch(/box-shadow:\s*var\(--shadow-focus\)/);
  });
});

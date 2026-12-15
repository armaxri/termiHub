import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { contrastRatio } from "./contrast";
import { darkTheme } from "./dark";
import { lightTheme } from "./light";
import { solarizedDarkTheme } from "./solarized-dark";
import { solarizedLightTheme } from "./solarized-light";
import { highContrastDarkTheme } from "./high-contrast-dark";
import { highContrastLightTheme } from "./high-contrast-light";

/**
 * Settings ▸ Editor language-package and custom-grammar names (#6533).
 *
 * Each name sat on a raised `--bg-tertiary` row (`--bg-hover` on hover) but was
 * painted with `--text-disabled` (1.3–2.1:1). It now uses the
 * `.settings-panel__file-path--secondary` modifier, which reads
 * `--text-secondary-on-selection`. This pins both halves: the token passes AA on
 * both row surfaces in every built-in theme, and the CSS rule reads it.
 */

const AA_NORMAL_TEXT = 4.5;
const BUILT_IN_THEMES = [
  darkTheme,
  lightTheme,
  solarizedDarkTheme,
  solarizedLightTheme,
  highContrastDarkTheme,
  highContrastLightTheme,
];
const ROW_SURFACES = ["bgTertiary", "bgHover"] as const;

describe("settings secondary row label contrast (WCAG 2.2 AA)", () => {
  for (const theme of BUILT_IN_THEMES) {
    for (const surface of ROW_SURFACES) {
      it(`${theme.id} textSecondaryOnSelection meets AA on ${surface}`, () => {
        const ratio = contrastRatio(theme.colors.textSecondaryOnSelection, theme.colors[surface]);
        expect(ratio).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
      });
    }
  }
});

const CSS_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "styles/settings-form.css");

/** The declarations of the rule headed exactly by `selector` in `css`. */
function ruleBody(css: string, selector: string): string | undefined {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1];
}

describe("secondary row label reads the secondary-text token", () => {
  it(".settings-panel__file-path--secondary uses var(--text-secondary-on-selection)", () => {
    const body = ruleBody(readFileSync(CSS_PATH, "utf8"), ".settings-panel__file-path--secondary");
    expect(body, "rule not found").toBeDefined();
    expect(body).toMatch(/(^|[\s;])color:\s*var\(--text-secondary-on-selection\)/);
    expect(body).not.toMatch(/--text-disabled/);
  });

  it("is declared after .settings-panel__file-path so it wins the cascade", () => {
    const css = readFileSync(CSS_PATH, "utf8");
    expect(css.indexOf("\n.settings-panel__file-path--secondary {")).toBeGreaterThan(
      css.indexOf("\n.settings-panel__file-path {")
    );
  });
});

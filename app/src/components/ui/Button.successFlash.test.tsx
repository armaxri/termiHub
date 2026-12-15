import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { contrastRatio } from "@/themes/contrast";
import { darkTheme } from "@/themes/dark";
import { lightTheme } from "@/themes/light";
import { solarizedDarkTheme } from "@/themes/solarized-dark";
import { solarizedLightTheme } from "@/themes/solarized-light";
import { highContrastDarkTheme } from "@/themes/high-contrast-dark";
import { highContrastLightTheme } from "@/themes/high-contrast-light";

/**
 * The async Button's success flash is readable on every variant (#6886).
 *
 * The pointer is still over the button when the flash shows, so a variant's
 * `:hover` rule (`.ui-btn--primary:hover:not(...)`, three simple selectors)
 * used to beat the one-class `.ui-btn--success` rule. On a primary button the
 * label and border turned green on the blue fill, well under 3:1. The success
 * rule must now out-rank every variant rule, hover included, and paint the
 * success token on a surface where it reaches 4.5:1 in every built-in theme.
 */

const UI_CSS = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "ui.css"), "utf8");

const THEMES = [
  darkTheme,
  lightTheme,
  solarizedDarkTheme,
  solarizedLightTheme,
  highContrastDarkTheme,
  highContrastLightTheme,
];

const VARIANTS = ["primary", "secondary", "ghost", "danger", "danger-filled", "link"];

/** Every rule as `[selectors, declarations]`, selectors split on commas. */
function rules(): Array<[string[], Map<string, string>]> {
  const out: Array<[string[], Map<string, string>]> = [];
  const css = UI_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1].split(",").map((sel) => sel.trim());
    const decls = new Map<string, string>();
    for (const decl of m[2].split(";")) {
      const idx = decl.indexOf(":");
      if (idx < 0) continue;
      decls.set(decl.slice(0, idx).trim(), decl.slice(idx + 1).trim());
    }
    out.push([selectors, decls]);
  }
  return out;
}

/**
 * Class/attribute/pseudo-class count of a selector — the only specificity
 * column these button rules use. `:not(x)` counts as its argument.
 */
function specificity(selector: string): number {
  const flat = selector.replace(/:not\(([^)]*)\)/g, "$1");
  return (flat.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g) ?? []).length;
}

/** The success rule's selectors and declarations. */
function successRule(): [string[], Map<string, string>] {
  const found = rules().filter(([selectors]) =>
    selectors.some((s) => s.includes("ui-btn--success"))
  );
  expect(found.length, "rules styling the success flash").toBe(1);
  return found[0];
}

describe("Button success flash (#6886)", () => {
  it("styles the flash with tokens only: success text and border on the page background", () => {
    const [, decls] = successRule();
    expect(decls.get("background")).toBe("var(--bg-primary)");
    expect(decls.get("color")).toBe("var(--color-success)");
    expect(decls.get("border-color")).toBe("var(--color-success)");
  });

  it("out-ranks every variant rule, its hover included", () => {
    const [selectors] = successRule();
    const plain = selectors.find((s) => !s.includes(":hover"));
    const hover = selectors.find((s) => s.includes(":hover"));
    expect(plain, "a non-hover success selector").toBeDefined();
    expect(hover, "a hover success selector").toBeDefined();

    for (const variant of VARIANTS) {
      for (const [variantSelectors, decls] of rules()) {
        if (!decls.has("background") && !decls.has("color")) continue;
        for (const sel of variantSelectors) {
          // Only a variant's own live rules compete: the disabled rules never
          // meet the flash (a flashing button is enabled), and one-off
          // compound rules belong to buttons that never flash.
          if (sel !== `.ui-btn--${variant}` && !sel.startsWith(`.ui-btn--${variant}:hover`)) {
            continue;
          }
          const against = sel.includes(":hover") ? hover! : plain!;
          expect(specificity(against), `${against} vs ${sel}`).toBeGreaterThan(specificity(sel));
        }
      }
    }
  });

  for (const theme of THEMES) {
    it(`${theme.id}: the success label reaches 4.5:1 on its background`, () => {
      const { colorSuccess, bgPrimary } = theme.colors;
      expect(contrastRatio(colorSuccess, bgPrimary)).toBeGreaterThanOrEqual(4.5);
    });
  }
});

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
 * A disabled primary still reads as the primary action (#6719), and has one
 * look whether it is natively disabled or aria-disabled (#6798).
 *
 * The unlock dialog's Unlock is disabled while the password field is empty.
 * It used to fall back to the generic `.ui-btn[disabled]` grey box, the same
 * look as the secondary Cancel beside it, so the dialog's main action was not
 * recognisable. A disabled primary now keeps a dimmed accent fill.
 *
 * The connection editor's Save is aria-disabled instead (keyboard-reachable,
 * #5286). It had its own 50% fill and body-text label (#6695), while the
 * native one used a 60% fill and a 70% on-accent label, so the same state
 * looked different. Both selectors now share one rule.
 *
 * The label must reach 3:1 against the fill in every built-in theme, high
 * contrast included; the fill must stand apart from a secondary button's
 * surface and from the live accent.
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

const NATIVE = ".ui-btn--primary[disabled]";
const ARIA = '.ui-btn--primary[aria-disabled="true"]:not([disabled])';

/** The disabled fill must differ visibly from a secondary button's surface. */
const MIN_FILL_VS_SECONDARY = 1.5;
/** The disabled label must reach 3:1 on its fill (#6798). */
const MIN_LABEL_ON_FILL = 3;
/** The disabled fill must be visibly weaker than the live accent. */
const MIN_FILL_VS_ACCENT = 1.2;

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

/** Declarations of the single rule listing `selector`. */
function ruleDecls(selector: string): Map<string, string> {
  const found = rules().filter(([selectors]) => selectors.includes(selector));
  expect(found.length, `rules listing ${selector}`).toBe(1);
  return found[0][1];
}

/** `#rrggbb` → RGB channels. */
function rgb(hex: string): number[] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

/** `color-mix(in srgb, a p%, b)` for opaque colours, as `#rrggbb`. */
function mix(a: string, b: string, percent: number): string {
  const p = percent / 100;
  const [ca, cb] = [rgb(a), rgb(b)];
  return (
    "#" +
    ca
      .map((v, i) =>
        Math.round(v * p + cb[i] * (1 - p))
          .toString(16)
          .padStart(2, "0")
      )
      .join("")
  );
}

const RULE = ruleDecls(NATIVE);
const FILL_DECL = RULE.get("--ui-btn-primary-disabled-fill") ?? "";
const FILL_PCT = Number(
  /^color-mix\(in srgb, var\(--accent-color\) (\d+)%, var\(--bg-tertiary\)\)$/.exec(FILL_DECL)?.[1]
);

describe("disabled primary Button keeps the primary look (#6719, #6798)", () => {
  it("overrides the generic grey disabled box with a dimmed accent fill", () => {
    expect(ruleDecls(".ui-btn[disabled]").get("background")).toBe("var(--bg-tertiary)");
    expect(FILL_PCT).toBeGreaterThan(0);
    expect(FILL_PCT).toBeLessThan(100);
    expect(RULE.get("background")).toBe("var(--ui-btn-primary-disabled-fill)");
    expect(RULE.get("border-color")).toBe("var(--ui-btn-primary-disabled-fill)");
    expect(RULE.get("color")).toBe("var(--text-primary)");
  });

  it("gives native and aria-disabled primaries the same single rule (#6798)", () => {
    const shared = rules().filter(([sels]) => sels.includes(NATIVE) && sels.includes(ARIA));
    expect(shared.length).toBe(1);
    expect(ruleDecls(ARIA)).toEqual(RULE);
    // No other rule overrides a colour for just one of the two.
    for (const [selectors, decls] of rules()) {
      const one = selectors.some((sel) => sel === NATIVE || sel === ARIA);
      if (!one || (selectors.includes(NATIVE) && selectors.includes(ARIA))) continue;
      for (const prop of ["background", "border-color", "color"]) {
        expect(decls.has(prop), `${selectors.join(", ")} sets ${prop}`).toBe(false);
      }
    }
  });

  it("uses tokens only and no element opacity", () => {
    for (const value of RULE.values()) expect(value).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    expect(RULE.has("opacity")).toBe(false);
  });

  it.each(THEMES)("stays recognisable and legible in the $id theme", (theme) => {
    const { accentColor, bgTertiary, textPrimary } = theme.colors;
    const fill = mix(accentColor, bgTertiary, FILL_PCT);
    // Not the secondary look: the fill stands apart from a secondary's surface.
    expect(contrastRatio(fill, bgTertiary)).toBeGreaterThanOrEqual(MIN_FILL_VS_SECONDARY);
    // Reduced emphasis: visibly weaker than the live accent.
    expect(contrastRatio(fill, accentColor)).toBeGreaterThanOrEqual(MIN_FILL_VS_ACCENT);
    // The label reaches 3:1 on the dimmed fill.
    expect(contrastRatio(textPrimary, fill)).toBeGreaterThanOrEqual(MIN_LABEL_ON_FILL);
  });
});

describe("link Button variant (#6719)", () => {
  it("draws no box and uses the AA link token, underlined", () => {
    const link = ruleDecls(".ui-btn--link");
    expect(link.get("color")).toBe("var(--text-link)");
    expect(link.get("background")).toBe("transparent");
    expect(link.get("padding")).toBe("0");
    expect(link.get("text-decoration")).toBe("underline");
  });

  it("stays boxless when disabled", () => {
    const sel = [...UI_CSS.matchAll(/(?:^|\n)([^{}]*\.ui-btn--link\[disabled\][^{]*)\{([^}]*)\}/g)];
    expect(sel.length).toBe(1);
    expect(sel[0][2]).toMatch(/background:\s*transparent/);
    expect(sel[0][2]).toMatch(/color:\s*var\(--text-disabled\)/);
  });
});

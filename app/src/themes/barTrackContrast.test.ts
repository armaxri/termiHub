/**
 * The one bar's track and fills (#8079). A meter whose track you cannot see
 * does not say "11% of a whole": Disk at 11% in the monitoring popover read as
 * no bar at all, because its track (`--bg-tertiary`, no border) barely differed
 * from the popover. The shared `ui/Progress` track now carries a `--border-input`
 * boundary, which must reach 3:1 (WCAG 2.2 SC 1.4.11) on every surface a bar
 * sits on, and each fill tone must reach 3:1 on the track, in every built-in
 * theme, high contrast included.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { contrastRatio } from "./contrast";
import { darkTheme } from "./dark";
import { lightTheme } from "./light";
import { solarizedDarkTheme } from "./solarized-dark";
import { solarizedLightTheme } from "./solarized-light";
import { highContrastDarkTheme } from "./high-contrast-dark";
import { highContrastLightTheme } from "./high-contrast-light";
import type { ThemeColors, ThemeDefinition } from "./types";

const NON_TEXT = 3;
const THEMES: ThemeDefinition[] = [
  darkTheme,
  lightTheme,
  solarizedDarkTheme,
  solarizedLightTheme,
  highContrastDarkTheme,
  highContrastLightTheme,
];

/**
 * Where bars sit: the main view (bgPrimary), dialogs and the status bar
 * (bgSecondary), the sidebar (sidebarBg) and popovers (bgDropdown).
 */
const BAR_SURFACES: (keyof ThemeColors)[] = ["bgPrimary", "bgSecondary", "sidebarBg", "bgDropdown"];
/** The track's own fill, under the bar's value. */
const TRACK: keyof ThemeColors = "bgTertiary";
/** The track's boundary. */
const TRACK_BORDER: keyof ThemeColors = "borderInput";
/** The fill of each tone, as the theme key and the CSS variable ui.css uses. */
const TONES: Record<string, { key: keyof ThemeColors; cssVar: string }> = {
  accent: { key: "textAccent", cssVar: "--text-accent" },
  success: { key: "colorSuccess", cssVar: "--color-success" },
  warning: { key: "colorWarning", cssVar: "--color-warning" },
  critical: { key: "colorError", cssVar: "--color-error" },
  neutral: { key: "textSecondary", cssVar: "--text-secondary" },
};

describe("the bar track (#8079)", () => {
  for (const theme of THEMES) {
    for (const surface of BAR_SURFACES) {
      const [a, b] = [theme.colors[TRACK_BORDER], theme.colors[surface]];
      it(`${theme.id}: the track boundary (${a}) reaches 3:1 on ${surface} (${b})`, () => {
        expect(contrastRatio(a, b)).toBeGreaterThanOrEqual(NON_TEXT);
      });
    }
  }
});

describe("the bar fills (#8079)", () => {
  for (const theme of THEMES) {
    for (const [tone, { key }] of Object.entries(TONES)) {
      const [a, b] = [theme.colors[key], theme.colors[TRACK]];
      it(`${theme.id}: the ${tone} fill (${a}) reaches 3:1 on the track (${b})`, () => {
        expect(contrastRatio(a, b)).toBeGreaterThanOrEqual(NON_TEXT);
      });
    }
  }
});

describe("the bar's CSS draws those tokens (#8079)", () => {
  const css = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "components", "ui", "ui.css"),
    "utf8"
  );
  /** The body of the first rule for exactly `selector`. */
  const rule = (selector: string) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  };

  it("gives the track its fill and a token boundary", () => {
    const body = rule(".ui-progress");
    expect(body).toMatch(/background(-color)?:\s*var\(--bg-tertiary\)/);
    expect(body).toMatch(/border:\s*1px solid var\(--border-input\)/);
  });

  it.each(Object.entries(TONES))("fills the %s tone with its token", (tone, { cssVar }) => {
    expect(rule(`.ui-progress--${tone}`)).toMatch(
      new RegExp(`--ui-progress-fill:\\s*var\\(${cssVar}\\)`)
    );
  });

  it("uses no literal colour in the bar's rules", () => {
    const barRules = [...css.matchAll(/(^|\n)(\.ui-progress[^{]*)\{([^}]*)\}/g)];
    expect(barRules.length).toBeGreaterThan(0);
    for (const [, , selector, body] of barRules) {
      expect(body, selector.trim()).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    }
  });
});

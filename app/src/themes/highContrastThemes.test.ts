/**
 * High contrast dark and High contrast light (#6569).
 *
 * Grades both themes against the issue's targets, with every ratio computed
 * from the theme tokens:
 * - text roles reach WCAG AAA (7:1, SC 1.4.6) on every surface they sit on,
 *   including hovered and selected rows;
 * - borders, the focus ring, indicators and state dots reach 3:1 (SC 1.4.11);
 * - the terminal ANSI palette reaches 7:1 on the terminal background, with
 *   each bright colour visibly apart from its normal colour.
 * The documented exceptions (ANSI black/white, disabled text) are graded at
 * the level their comments in `high-contrast-*.ts` promise.
 */
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { contrastRatio } from "./contrast";
import { COLOR_TOKEN_KEYS } from "./colorTokens";
import { COLOR_TO_CSS_VAR, applyTheme, resolveTheme } from "./engine";
import { BASE_THEME_ORDER } from "./customThemes";
import { darkTheme } from "./dark";
import { highContrastDarkTheme } from "./high-contrast-dark";
import { highContrastLightTheme } from "./high-contrast-light";
import type { ThemeColors, ThemeDefinition } from "./types";

const AAA = 7;
const AA = 4.5;
const NON_TEXT = 3;
/** Normal vs bright ANSI: far enough apart in luminance to tell apart. */
const ANSI_PAIR_MIN = 1.4;

const HC_THEMES: ThemeDefinition[] = [highContrastDarkTheme, highContrastLightTheme];

/** Every opaque surface text is drawn on, including hovered and selected rows. */
const TEXT_SURFACES = [
  "bgPrimary",
  "bgSecondary",
  "bgTertiary",
  "bgHover",
  "bgActive",
  "bgInput",
  "bgDropdown",
  "sidebarBg",
  "sidebarHeaderBg",
  "tabBg",
  "tabActiveBg",
] as const satisfies readonly (keyof ThemeColors)[];

/** Text roles held to AAA everywhere. */
const AAA_TEXT = [
  "textPrimary",
  "textSecondary",
  "textSecondaryOnSelection",
  "textMuted",
  "textMutedOnSelection",
  "textAccent",
  "textLink",
  "colorSuccess",
  "colorWarning",
  "colorError",
  "colorInfo",
] as const satisfies readonly (keyof ThemeColors)[];

/** Boundaries and indicators held to 3:1 on every surface. */
const NON_TEXT_TOKENS = [
  "borderPrimary",
  "borderSecondary",
  "borderInput",
  "focusBorder",
  "accentColor",
  "stateConnected",
  "stateConnecting",
  "stateDisconnected",
  "colorNotice",
  "broadcastAccent",
  "macroAccent",
] as const satisfies readonly (keyof ThemeColors)[];

const NORMAL_BRIGHT_PAIRS = [
  ["ansiRed", "ansiBrightRed"],
  ["ansiGreen", "ansiBrightGreen"],
  ["ansiYellow", "ansiBrightYellow"],
  ["ansiBlue", "ansiBrightBlue"],
  ["ansiMagenta", "ansiBrightMagenta"],
  ["ansiCyan", "ansiBrightCyan"],
] as const satisfies readonly (readonly [keyof ThemeColors, keyof ThemeColors])[];

/** The ANSI colours each theme exempts from 7:1, with the reason in its file. */
const ANSI_EXEMPT: Record<string, (keyof ThemeColors)[]> = {
  "high-contrast-dark": ["ansiBlack"],
  "high-contrast-light": ["ansiWhite", "ansiBrightWhite"],
};

const ANSI_KEYS = COLOR_TOKEN_KEYS.filter((k) => k.startsWith("ansi"));

describe.each(HC_THEMES)("$name (#6569)", (theme) => {
  const c = theme.colors;

  it("defines every colour token, like the other built-in themes", () => {
    const keys = Object.keys(COLOR_TO_CSS_VAR) as (keyof ThemeColors)[];
    expect(Object.keys(c).sort()).toEqual([...keys].sort());
    for (const key of keys) expect(c[key]).toBeTruthy();
  });

  it("resolves from its setting value and is marked high-contrast", () => {
    expect(resolveTheme(theme.id)).toBe(theme);
    expect(theme.highContrast).toBe(true);
  });

  it("can seed a custom theme", () => {
    expect(BASE_THEME_ORDER).toContain(theme);
  });

  for (const fg of AAA_TEXT) {
    for (const bg of TEXT_SURFACES) {
      it(`${fg} (${c[fg]}) reaches AAA on ${bg} (${c[bg]})`, () => {
        expect(contrastRatio(c[fg], c[bg])).toBeGreaterThanOrEqual(AAA);
      });
    }
  }

  it("textDisabled is exempt but stays at AA on every surface", () => {
    for (const bg of TEXT_SURFACES) {
      expect(contrastRatio(c.textDisabled, c[bg])).toBeGreaterThanOrEqual(AA);
    }
  });

  it("text on the accent (primary buttons) reaches AAA, hovered too", () => {
    expect(contrastRatio(c.textOnAccent, c.accentColor)).toBeGreaterThanOrEqual(AAA);
    expect(contrastRatio(c.textOnAccent, c.accentHover)).toBeGreaterThanOrEqual(AAA);
  });

  for (const fg of NON_TEXT_TOKENS) {
    it(`${fg} (${c[fg]}) reaches 3:1 on every surface`, () => {
      for (const bg of TEXT_SURFACES) {
        expect(contrastRatio(c[fg], c[bg]), bg).toBeGreaterThanOrEqual(NON_TEXT);
      }
    });
  }

  it("the activity bar: active icon AAA, inactive 3:1 and clearly apart, bar 3:1", () => {
    const { activityBarActive: active, activityBarInactive: inactive, activityBarBg: bg } = c;
    expect(contrastRatio(active, bg)).toBeGreaterThanOrEqual(AAA);
    // Documented exception: inactive icons stay at 3:1 so the active one stands out.
    expect(contrastRatio(inactive, bg)).toBeGreaterThanOrEqual(NON_TEXT);
    expect(contrastRatio(active, inactive)).toBeGreaterThanOrEqual(NON_TEXT);
    expect(contrastRatio(c.activityBarIndicator, bg)).toBeGreaterThanOrEqual(NON_TEXT);
  });

  it("the terminal foreground and cursor reach AAA on the terminal", () => {
    expect(contrastRatio(c.terminalFg, c.terminalBg)).toBeGreaterThanOrEqual(AAA);
    expect(contrastRatio(c.terminalCursor, c.terminalBg)).toBeGreaterThanOrEqual(AAA);
  });

  for (const key of ANSI_KEYS) {
    if (ANSI_EXEMPT[theme.id].includes(key)) continue;
    it(`${key} (${c[key]}) reaches AAA on the terminal (${c.terminalBg})`, () => {
      expect(contrastRatio(c[key], c.terminalBg)).toBeGreaterThanOrEqual(AAA);
    });
  }

  it("exempts only the ANSI colour(s) that are the background itself", () => {
    for (const key of ANSI_EXEMPT[theme.id]) {
      expect(contrastRatio(c[key], c.terminalBg)).toBeLessThan(1.5);
    }
  });

  for (const [normal, bright] of NORMAL_BRIGHT_PAIRS) {
    it(`${bright} is visibly apart from ${normal}`, () => {
      expect(contrastRatio(c[normal], c[bright])).toBeGreaterThanOrEqual(ANSI_PAIR_MIN);
    });
  }

  it("selected rows: text reaches AAA and the bar and outline reach 3:1", () => {
    const sel = theme.selection!;
    for (const bg of [sel.bg, sel.bgHover]) {
      for (const fg of [
        "textPrimary",
        "textSecondaryOnSelection",
        "textMutedOnSelection",
      ] as const) {
        expect(contrastRatio(c[fg], bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(AAA);
      }
      expect(contrastRatio(sel.indicator, bg)).toBeGreaterThanOrEqual(NON_TEXT);
    }
    // The outline and bar bound the row against the sidebar it sits on.
    expect(contrastRatio(sel.outline!, c.sidebarBg)).toBeGreaterThanOrEqual(NON_TEXT);
    expect(contrastRatio(sel.indicator, c.sidebarBg)).toBeGreaterThanOrEqual(NON_TEXT);
  });

  it("form controls: placeholder at AAA, off toggle and button border at 3:1", () => {
    const ctl = theme.controls!;
    expect(contrastRatio(ctl.placeholder!, c.bgInput)).toBeGreaterThanOrEqual(AAA);
    for (const bg of [c.bgPrimary, c.sidebarBg, c.bgTertiary]) {
      expect(contrastRatio(ctl.toggleOffTrack!, bg)).toBeGreaterThanOrEqual(NON_TEXT);
      expect(contrastRatio(ctl.secondaryButtonBorder!, bg)).toBeGreaterThanOrEqual(NON_TEXT);
    }
    expect(contrastRatio(ctl.toggleOffThumb!, ctl.toggleOffTrack!)).toBeGreaterThanOrEqual(
      NON_TEXT
    );
  });
});

describe("high-contrast chrome switch (#6569)", () => {
  afterEach(() => applyTheme("dark"));

  it("applying a high-contrast theme marks the root; any other theme clears it", () => {
    applyTheme("high-contrast-dark");
    expect(document.documentElement.dataset.contrast).toBe("high");
    applyTheme("high-contrast-light");
    expect(document.documentElement.dataset.contrast).toBe("high");
    applyTheme("dark");
    expect(document.documentElement.dataset.contrast).toBeUndefined();
  });

  it("no other built-in theme is high-contrast", () => {
    for (const theme of BASE_THEME_ORDER.filter((t) => !HC_THEMES.includes(t))) {
      expect(theme.highContrast).toBeUndefined();
    }
    expect(darkTheme.highContrast).toBeUndefined();
  });

  const css = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "styles", "high-contrast.css"),
    "utf8"
  );

  it("the stylesheet thickens the focus ring and the selected-row bar", () => {
    expect(css).toMatch(/:root\[data-contrast="high"\]\s*\{[^}]*--focus-ring-width:\s*3px/);
    expect(css).toMatch(/--selected-row-shadow:\s*inset 4px 0 0 0 var\(--selected-row-indicator\)/);
  });

  it("outlines hovered rows and highlighted menu items, and borders ghost buttons", () => {
    expect(css).toMatch(/\[role="treeitem"\][\s\S]*:hover[\s\S]*outline: 1px solid/);
    expect(css).toMatch(/\.ui-menu__item\[data-highlighted\]\s*\{[^}]*outline:/);
    expect(css).toMatch(/\.ui-btn--ghost\s*\{[^}]*border-color:/);
  });

  it("draws the sidebar edge in the panel-border colour, so it never doubles (MT-UI-13)", () => {
    expect(css).toMatch(/\.sidebar\s*\{[^}]*border-right-color:\s*var\(--panel-border\)/);
  });

  it("is imported right after the variables", () => {
    const global = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "styles", "global.css"),
      "utf8"
    );
    expect(global).toContain('@import "./variables.css";\n@import "./high-contrast.css";');
  });
});

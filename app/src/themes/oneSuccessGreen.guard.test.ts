import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { dirname, join, relative, sep } from "path";
import { fileURLToPath } from "url";

import { COLOR_TOKEN_KEYS } from "./colorTokens";
import { BASE_THEME_ORDER } from "./customThemes";
import { COLOR_TO_CSS_VAR } from "./engine";
import type { ThemeColors } from "./types";

/**
 * One running / connected / OK green (#8165).
 *
 * The agent's connected dot used `--state-connected` while running services,
 * background sessions and `StatusDot` success used `--color-success`: two
 * greens for one state, side by side in the sidebars. `--color-success`
 * (`ThemeColors.colorSuccess`) is now the only one. This guard fails if a
 * second "connected" / "running" / "online" green token comes back, if a
 * stylesheet names the removed `--state-connected`, or if a built-in theme
 * gives another status or indicator token a green of its own.
 */

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Words that name the running / connected / OK state in a token's name. */
const SUCCESS_WORDS = new Set([
  "connected",
  "running",
  "online",
  "success",
  "healthy",
  "ok",
  "live",
]);

/** Whether a camelCase key or kebab-case variable has a success word in its name. */
function namesSuccess(name: string): boolean {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((word) => SUCCESS_WORDS.has(word));
}

/** The one token allowed to carry the success green. */
const ONE_GREEN_KEY: keyof ThemeColors = "colorSuccess";
const ONE_GREEN_VAR = "--color-success";

/** Tokens that may be green for another reason: terminal colours, not UI state. */
const OTHER_PURPOSE = /^(ansi|terminal)/;

/** Every `.css` file under app/src. */
function cssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...cssFiles(full));
    else if (entry.endsWith(".css")) out.push(full);
  }
  return out;
}

/** HSL hue (degrees) and saturation (0-1) of a `#rrggbb` colour, or null. */
function hueSat(color: string): { hue: number; sat: number } | null {
  const m = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return null;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return { hue: 0, sat: 0 };
  const l = (max + min) / 2;
  const sat = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { hue: (h * 60 + 360) % 360, sat };
}

/** Whether a colour reads as green: hue 80-170°, clearly saturated. */
function isGreen(color: string): boolean {
  const hs = hueSat(color);
  return hs !== null && hs.hue >= 80 && hs.hue <= 170 && hs.sat >= 0.25;
}

describe("one running/connected/OK green (#8165)", () => {
  it("only colorSuccess names the success state among the theme tokens", () => {
    const named = COLOR_TOKEN_KEYS.filter(namesSuccess);
    expect(named).toEqual([ONE_GREEN_KEY]);
  });

  it("only --color-success names the success state among the theme CSS variables", () => {
    const named = Object.values(COLOR_TO_CSS_VAR).filter(namesSuccess);
    expect(named).toEqual([ONE_GREEN_VAR]);
  });

  it("no stylesheet declares or uses a second success/connected variable", () => {
    const offenders: string[] = [];
    for (const file of cssFiles(SRC_DIR)) {
      const css = readFileSync(file, "utf8");
      const rel = relative(SRC_DIR, file).split(sep).join("/");
      for (const m of css.matchAll(/(?:^|[{;])\s*(--[a-z0-9-]+)\s*:/gm)) {
        const name = m[1];
        // Tints derived from --color-success (e.g. --color-success-bg) are fine;
        // a fresh green under another name is not.
        if (name.startsWith(ONE_GREEN_VAR)) continue;
        if (namesSuccess(name)) {
          offenders.push(`${rel}: declares ${name}`);
        }
      }
      if (css.includes("--state-connected")) offenders.push(`${rel}: uses --state-connected`);
    }
    expect(offenders).toEqual([]);
  });

  for (const theme of BASE_THEME_ORDER) {
    it(`${theme.id}: colorSuccess is the only green status/indicator token`, () => {
      expect(isGreen(theme.colors.colorSuccess)).toBe(true);
      const greens = (Object.keys(theme.colors) as (keyof ThemeColors)[]).filter(
        (k) => k !== ONE_GREEN_KEY && !OTHER_PURPOSE.test(k) && isGreen(theme.colors[k])
      );
      expect(greens).toEqual([]);
    });
  }
});

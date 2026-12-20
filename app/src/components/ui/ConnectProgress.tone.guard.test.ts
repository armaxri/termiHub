import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * One event, one meaning on the connect overlay (#8260). A timed-out connect
 * drew an amber clock badge over a red failed stage and a red error box: three
 * tones for one outcome. The resting tone now comes from one place: the root's
 * `data-tone` (set from `RESTING_LOOK` in `ConnectProgress.tsx`), and the
 * badge, the failed stage and the error box are toned by it alone. This guard
 * reads `ui.css` and fails when
 *
 * - a resting outcome is toned by its phase (`data-phase="timeout"` …) rather
 *   than by `data-tone`, or
 * - for a tone, the badge, the failed stage's dot and label and the error box
 *   do not resolve to the same colour token.
 */

const CSS = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "ui.css"),
  "utf8"
).replace(/\/\*[\s\S]*?\*\//g, "");

interface Rule {
  selector: string;
  body: string;
}

const RULES: Rule[] = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m) =>
  m[1].split(",").map((s) => ({ selector: s.trim().replace(/\s+/g, " "), body: m[2] }))
);

const ROOT = ".ui-connect-progress";
const PARTS = {
  badge: { selector: ".ui-connect-progress__badge", prop: "color" },
  badgeTint: { selector: ".ui-connect-progress__badge", prop: "background" },
  stepDot: {
    selector: '.ui-connect-progress__step[data-state="failed"] .ui-connect-progress__step-dot',
    prop: "background",
  },
  stepLabel: {
    selector: '.ui-connect-progress__step[data-state="failed"] .ui-connect-progress__step-label',
    prop: "color",
  },
  error: { selector: ".ui-connect-progress__error", prop: "color" },
} as const;

/** The `var(--x)` a declaration of `prop` reads in `body`, if any. */
function declared(body: string, prop: string): string | null {
  const m = new RegExp(`(?:^|[\\s;])${prop}:\\s*var\\((--[a-z0-9-]+)\\)`).exec(body);
  return m ? m[1] : null;
}

/** The colour token a part takes under `tone` (`null` = the untoned base rule). */
function tokenOf(part: keyof typeof PARTS, tone: string | null): string | null {
  const { selector, prop } = PARTS[part];
  const candidates: string[] = [selector];
  if (tone) candidates.push(`${ROOT}[data-tone="${tone}"] ${selector}`);
  let token: string | null = null;
  for (const r of RULES) {
    if (!candidates.includes(r.selector)) continue;
    token = declared(r.body, prop) ?? token;
  }
  return token;
}

/** The resting tones ConnectProgress sets (RESTING_LOOK's `tone` values). */
const SOURCE = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "ConnectProgress.tsx"),
  "utf8"
);

describe("the connect overlay's resting tone has one source (#8260)", () => {
  it("tones no resting outcome by its phase", () => {
    const byPhase = RULES.filter((r) =>
      /\.ui-connect-progress\[data-phase="(failed|timeout|aborted)"\]/.test(r.selector)
    ).map((r) => r.selector);
    // Key the look on data-tone; the phase → tone mapping lives in RESTING_LOOK.
    expect(byPhase).toEqual([]);
  });

  it("maps a timeout to the failure tone, like a failed connect", () => {
    expect(SOURCE).toMatch(/failed:\s*\{\s*tone:\s*"failure"/);
    expect(SOURCE).toMatch(/timeout:\s*\{\s*tone:\s*"failure"/);
    expect(SOURCE).toMatch(/aborted:\s*\{\s*tone:\s*"neutral"/);
  });

  it("paints the failure badge, failed stage and error box in one token", () => {
    const tokens = {
      badge: tokenOf("badge", "failure"),
      stepDot: tokenOf("stepDot", "failure"),
      stepLabel: tokenOf("stepLabel", "failure"),
      error: tokenOf("error", "failure"),
    };
    expect(tokens).toEqual({
      badge: "--color-error",
      stepDot: "--color-error",
      stepLabel: "--color-error",
      error: "--color-error",
    });
    expect(tokenOf("badgeTint", "failure")).toBe("--color-error-bg");
  });

  it("paints the neutral (aborted) badge and stopped stage in one token", () => {
    // An abort shows no error box (#8041), so only the badge and the stage.
    expect({
      badge: tokenOf("badge", "neutral"),
      stepDot: tokenOf("stepDot", "neutral"),
      stepLabel: tokenOf("stepLabel", "neutral"),
    }).toEqual({
      badge: "--text-secondary",
      stepDot: "--text-secondary",
      stepLabel: "--text-secondary",
    });
  });

  it("uses no warning tone anywhere on the resting overlay", () => {
    const warned = RULES.filter(
      (r) =>
        r.selector.includes("ui-connect-progress") && /--color-warning|--bg-warning/.test(r.body)
    ).map((r) => r.selector);
    expect(warned).toEqual([]);
  });
});

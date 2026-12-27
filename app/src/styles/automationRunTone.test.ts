import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { dirname, join, relative, resolve, sep } from "path";
import { fileURLToPath } from "url";

import { AUTOMATION_RUN_STATES, runToneClass } from "@/utils/automationRunTone";

/**
 * One automation run state, one colour (#8062). The tab's "waits" badge was
 * violet while the wait bar and the sidebar row were amber. Every run-state
 * colour now comes from the one map in `automationRunTone.css`; the surfaces
 * paint with `var(--run-tone)` only.
 */

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");
const MAP = "styles/automationRunTone.css";

/** `[selector, declarations]` for every rule in `css`, comments removed. */
function rules(css: string): [string, string][] {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...code.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]]);
}

/** The surfaces that show a run state, and which of their rules colour one. */
const SURFACES: [string, RegExp][] = [
  // The wait bar is about nothing but a waiting run.
  ["components/Automations/WaitingRunBar.css", /\.waiting-run/],
  ["components/AutomationSidebar/AutomationSidebar.css", /--(running|waiting|failed)\b/],
  ["styles/broadcast.css", /\.tab__automation-badge/],
  ["components/StatusBar/StatusBar.css", /\.status-bar__item--automation/],
];

/** Properties that paint. */
const PAINT =
  /^(color|background(-color)?|border(-[a-z]+)*|outline(-color)?|box-shadow|fill|stroke)$/;

/** What a run-state rule may paint with besides the state's tone. */
const NEUTRAL = /^--(run-tone|text-(primary|secondary)|shadow-focus|radius-[a-z]+|spacing-[a-z]+)$/;

/** The painting values in `declarations` that are not the run tone or neutral. */
function foreignColours(declarations: string): string[] {
  return declarations
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean)
    .flatMap((decl) => {
      const [prop, ...rest] = decl.split(":");
      const value = rest.join(":");
      if (!PAINT.test(prop.trim())) return [];
      const vars = [...value.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]);
      const literal = /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(value);
      return literal || vars.some((v) => !NEUTRAL.test(v)) ? [decl] : [];
    });
}

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : cssFiles(path);
    return name.endsWith(".css") ? [path] : [];
  });
}

describe("automation run-state colours (#8062)", () => {
  it("the map gives every run state its tone", () => {
    const css = read(MAP);
    for (const state of AUTOMATION_RUN_STATES) {
      const rule = rules(css).find(([sel]) =>
        sel.split(",").some((s) => s.trim() === `.${runToneClass(state)}`)
      );
      expect(rule?.[1], state).toMatch(/--run-tone:\s*var\(--[\w-]+\)/);
    }
  });

  it("waiting has one tone, distinct from running", () => {
    const tone = (state: string) =>
      rules(read(MAP))
        .find(([sel]) => sel.split(",").some((s) => s.trim() === `.run-tone--${state}`))![1]
        .trim();
    expect(tone("waiting")).not.toEqual(tone("running"));
  });

  it("only the map sets --run-tone", () => {
    const setters = cssFiles(SRC)
      .filter((path) => /--run-tone\s*:/.test(readFileSync(path, "utf8")))
      .map((path) => relative(SRC, path).split(sep).join("/"));
    expect(setters).toEqual([MAP]);
  });

  it.each(SURFACES)("%s colours a run state only with var(--run-tone)", (file, runState) => {
    const found = rules(read(file))
      .filter(([selector]) => runState.test(selector))
      .flatMap(([selector, declarations]) =>
        foreignColours(declarations).map((decl) => `${selector} { ${decl} }`)
      );
    expect(found).toEqual([]);
  });

  it("finds a foreign colour and lets the tone and neutrals through", () => {
    expect(foreignColours("color: var(--macro-accent)")).toEqual(["color: var(--macro-accent)"]);
    expect(foreignColours("background: #f59e0b")).toEqual(["background: #f59e0b"]);
    expect(foreignColours("color: var(--run-tone); font-weight: var(--font-weight-x)")).toEqual([]);
    expect(
      foreignColours("background: color-mix(in srgb, var(--run-tone) 12%, transparent)")
    ).toEqual([]);
  });

  it.each([
    "components/Terminal/TabAutomationBadge.tsx",
    "components/Automations/WaitingRunBar.tsx",
    "components/AutomationSidebar/AutomationRow.tsx",
    "components/StatusBar/AutomationRunStatus.tsx",
  ])("%s names its run state through runToneClass", (file) => {
    expect(read(file)).toMatch(/runToneClass\(/);
  });
});

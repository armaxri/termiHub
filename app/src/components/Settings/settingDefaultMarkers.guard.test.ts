import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

/**
 * Guard (#7925): every "Default" / "Reset to default" marker on a Settings
 * page reads its default from `settingDefaultRules` — `registeredDefaultState`
 * for a `SettingsField`'s `defaultState`, `isSettingAtDefault` for a
 * `DefaultNumberInput` / `DefaultTextInput`'s `isDefault`. A page that computes
 * its own default can drift from the "changed" search filter and from Reset.
 */

const SETTINGS_DIR = dirname(fileURLToPath(import.meta.url));

/**
 * Files that pass a marker state through or mark something that is not a
 * setting. Each says why.
 */
const NOT_A_SETTINGS_PAGE: Record<string, string> = {
  "SettingsField.tsx": "renders the defaultState its caller passes in",
  "SettingDefaultMarker.tsx": "the marker itself",
  "DefaultNumberInput.tsx": "renders the isDefault its caller passes in",
  "DefaultTextInput.tsx": "renders the isDefault its caller passes in",
  "KeybindingRow.tsx": "marks a custom keyboard shortcut, not a setting default",
};

function pageSources(): [string, string][] {
  return readdirSync(SETTINGS_DIR)
    .filter((name) => name.endsWith(".tsx") && !name.includes(".test."))
    .filter((name) => !(name in NOT_A_SETTINGS_PAGE))
    .map((name) => [name, readFileSync(join(SETTINGS_DIR, name), "utf8")]);
}

/** The expression after each `<prop>={`, up to its closing brace at depth 0. */
function propExpressions(source: string, prop: string): string[] {
  const expressions: string[] = [];
  const opener = `${prop}={`;
  let from = 0;
  for (;;) {
    const start = source.indexOf(opener, from);
    if (start < 0) return expressions;
    let depth = 1;
    let i = start + opener.length;
    for (; i < source.length && depth > 0; i++) {
      if (source[i] === "{") depth++;
      else if (source[i] === "}") depth--;
    }
    expressions.push(source.slice(start + opener.length, i - 1).trim());
    from = i;
  }
}

describe("settings default markers read settingDefaultRules (#7925)", () => {
  const pages = pageSources();

  it("finds the marked pages (sanity check on the scan)", () => {
    const marked = pages.filter(([, src]) => propExpressions(src, "defaultState").length > 0);
    expect(marked.length).toBeGreaterThan(10);
  });

  it("builds every defaultState with registeredDefaultState", () => {
    const local: string[] = [];
    for (const [file, src] of pages) {
      for (const expr of propExpressions(src, "defaultState")) {
        if (!expr.includes("registeredDefaultState(")) local.push(`${file}: ${expr.slice(0, 80)}`);
      }
    }
    expect(local).toEqual([]);
  });

  it("reads every isDefault from isSettingAtDefault", () => {
    const local: string[] = [];
    for (const [file, src] of pages) {
      for (const expr of propExpressions(src, "isDefault")) {
        if (!expr.startsWith("isSettingAtDefault(")) local.push(`${file}: ${expr.slice(0, 80)}`);
      }
    }
    expect(local).toEqual([]);
  });

  it("keeps no helper that computes a default outside the rules", () => {
    const helpers = readFileSync(join(SETTINGS_DIR, "settingDefault.ts"), "utf8");
    expect(helpers).not.toMatch(/export function/);
    const users = pages
      .filter(([, src]) => /\b(switchDefault|selectDefault)\(/.test(src))
      .map(([file]) => file);
    expect(users).toEqual([]);
  });
});

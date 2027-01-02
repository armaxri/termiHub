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

/** The Settings hooks (`use*.ts`): they write settings for the pages (#10217). */
function hookSources(): [string, string][] {
  return readdirSync(SETTINGS_DIR)
    .filter((name) => /^use[A-Z]\w*\.ts$/.test(name))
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

/**
 * Switches and selects that do not store a setting with a default. Each says
 * why; every other one carries a "Default" / "Reset to default" marker (#8402).
 */
const ROWS_WITHOUT_DEFAULT: Record<string, string> = {
  "BiometricUnlockSettings.tsx: Unlock with":
    "enrolls this device's biometric unlock in the keychain, not a stored setting",
};

/** The opening tag of each `<SettingsField`, and the name of its first child element. */
function settingsFields(source: string): { tag: string; child: string }[] {
  const fields: { tag: string; child: string }[] = [];
  let from = 0;
  for (;;) {
    const start = source.indexOf("<SettingsField", from);
    if (start < 0) return fields;
    let depth = 0;
    let i = start;
    for (; i < source.length; i++) {
      const c = source[i];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0 && source[i - 1] !== "=") break;
    }
    const tag = source.slice(start, i);
    const child = /^\s*(?:\{[^<]*?)?<(\w+)/.exec(source.slice(i + 1, i + 400))?.[1] ?? "";
    fields.push({ tag, child });
    from = i;
  }
}

/** The field's label, as written in the source. */
function fieldLabel(tag: string): string {
  const match = /(?:^|\s)label=(?:"([^"]*)"|\{`?([^}`$]*))/.exec(tag);
  return (match?.[1] ?? match?.[2] ?? "").trim();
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

  it("marks every switch and select row with its default (#8402)", () => {
    const unmarked: string[] = [];
    const exempt = new Set(Object.keys(ROWS_WITHOUT_DEFAULT));
    for (const [file, src] of pages) {
      for (const { tag, child } of settingsFields(src)) {
        if (child !== "Toggle" && child !== "Select") continue;
        const marked = tag.includes("defaultState=");
        const key = `${file}: ${fieldLabel(tag)}`;
        if (!marked && !exempt.has(key)) unmarked.push(key);
        exempt.delete(key);
      }
    }
    expect(unmarked).toEqual([]);
    // An exemption whose row is gone or now marked is stale.
    expect([...exempt]).toEqual([]);
  });

  // A hand-wired marker skips useSettingReset: no Undo, focus falls to the
  // page and nothing is announced (#10211). KeybindingRow has its own Undo.
  it("renders no SettingDefaultMarker directly; rows pass defaultState (#10211)", () => {
    const direct = pages
      .filter(([, src]) => src.includes("<SettingDefaultMarker"))
      .map(([file]) => file);
    expect(direct).toEqual([]);
  });

  // `onChange({ ...settings, x })` rebuilds from the render's snapshot, so two
  // edits before a re-render drop the first (#2680, #10211). Use the updater
  // form, `onChange((prev) => ({ ...prev, x }))`. The Settings hooks count
  // too: a hook that writes after an await drops what changed meanwhile (#10217).
  it("writes settings with the updater form, never a snapshot (#10211, #10217)", () => {
    const hooks = hookSources();
    expect(hooks.map(([file]) => file)).toContain("useThemeFileTransfer.ts");
    const snapshots: string[] = [];
    for (const [file, src] of [...pages, ...hooks]) {
      const count = src.match(/onChange\(\{\s*\.\.\.settings\b/g)?.length ?? 0;
      if (count > 0) snapshots.push(`${file}: ${count}`);
    }
    expect(snapshots).toEqual([]);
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

/** Copy that states a switch's default in words: "Off by default", "is on by default". */
const DEFAULT_IN_WORDS = /\b(?:on|off|enabled|disabled) by default\b/i;

/** A page's source with its comments removed, so only rendered copy is checked. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("the Default marker is the one place a default is stated (#8452)", () => {
  // Every switch carries a "Default" marker (above), so copy beside it that
  // also says "Off by default." repeats it, and drifts when the default does.
  it("keeps 'on/off by default' out of every Settings page's copy", () => {
    const repeats: string[] = [];
    for (const [file, src] of pageSources()) {
      for (const line of withoutComments(src).split("\n")) {
        if (DEFAULT_IN_WORDS.test(line)) repeats.push(`${file}: ${line.trim().slice(0, 100)}`);
      }
    }
    expect(repeats).toEqual([]);
  });
});

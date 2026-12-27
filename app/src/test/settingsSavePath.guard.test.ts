// @vitest-environment node
/**
 * One save path for Settings (#9431). A Settings control that writes the
 * settings document itself, through the store's `updateSettingsWith` or
 * `updateSettings`, never shows "Saved" / "Not saved" beside its field and
 * fails with a toast that names no setting. Every control saves through
 * `useSettingsSave()` instead; only the panel, the shared save and the
 * documented import and restore flows write the document directly.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SETTINGS_DIR = fileURLToPath(new URL("../components/Settings/", import.meta.url));

/** Files that may write the settings document directly, and why. */
const ALLOWED: Record<string, string> = {
  // The panel's own save, which the shared save is built on.
  "SettingsPanel.tsx": "the panel's save",
  // The fallback of the shared save outside the panel (the updates overlay).
  "settingsSave.ts": "the shared save",
  // Restore and import flows: they replace parts of the document wholesale and
  // report through their own dialog or Undo toast.
  "restoreTheme.ts": "undo of a theme reset",
  "restoreKeybindings.ts": "undo of a shortcut reset",
  "useKeybindingFileTransfer.tsx": "shortcut file import",
  "PreferenceFileSettings.tsx": "preference file import",
};

/** A direct write of the settings document. */
const DIRECT_WRITE = /\bupdateSettingsWith\b|\bupdateSettings\b|\bupdateComposedSettingsWith\b/;

/** Every non-test TS/TSX source under `dir`, relative to the Settings folder. */
function sources(dir = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(`${SETTINGS_DIR}${dir}`)) {
    const rel = dir ? `${dir}/${name}` : name;
    if (statSync(`${SETTINGS_DIR}${rel}`).isDirectory()) out.push(...sources(rel));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !/\.d\.ts$/.test(name))
      out.push(rel);
  }
  return out;
}

/** `source` without its comments, so a comment that names the store action is fine. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("Settings has one save path (#9431)", () => {
  const files = sources();

  it("no Settings control writes the settings document past the shared save", () => {
    const offenders = files.filter(
      (file) =>
        !(file in ALLOWED) &&
        DIRECT_WRITE.test(code(readFileSync(`${SETTINGS_DIR}${file}`, "utf8")))
    );
    expect(offenders).toEqual([]);
  });

  it("every allowed file still writes directly (the allowlist holds no stale entry)", () => {
    const stale = Object.keys(ALLOWED).filter(
      (file) =>
        !files.includes(file) ||
        !DIRECT_WRITE.test(code(readFileSync(`${SETTINGS_DIR}${file}`, "utf8")))
    );
    expect(stale).toEqual([]);
  });
});

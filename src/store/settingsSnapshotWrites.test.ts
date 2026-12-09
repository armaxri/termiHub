/**
 * Guard (#7038): settings edits go through `updateSettingsWith(updater)`, which
 * builds the document from the freshest saved settings after in-flight saves
 * finish. A direct `updateSettings({ ...settings, x })` saves a snapshot taken
 * earlier (often at render time) and can undo a field another writer changed a
 * moment before (#7034).
 *
 * The allowlist names the only places that may still call `updateSettings`
 * directly, with how many calls each has. It may only shrink: a new direct call
 * fails here, and so does an entry whose calls were removed (drop the entry).
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { dirname, join, relative } from "path";
import { fileURLToPath } from "url";

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

const ALLOWED_DIRECT_CALLS: Record<string, number> = {
  // The implementation: updateSettingsWith resolves the document, then saves it.
  "store/slices/settingsSlice.ts": 2,
  // The settings screen's debounced save of the whole edited document; field
  // patches already go through updateSettingsWith.
  "components/Settings/SettingsPanel.tsx": 1,
};

/**
 * The only modules that may import the raw `saveSettings` command (#7143). Any
 * other writer saves a document it built itself and skips the #7034 ordering;
 * it goes through `updateSettingsWith` instead (the layout write does).
 */
const ALLOWED_RAW_SAVE_IMPORTS = [
  // The service re-export of the command.
  "services/storage.ts",
  // A list of confirmed workspace imports, saved without the slice's side
  // effects; moving it onto the ordered path is #7146.
  "services/savedConnectionTrust.ts",
  // The implementation behind updateSettings / updateSettingsWith.
  "store/slices/settingsSlice.ts",
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry) && !/\.(test|spec)\.tsx?$/.test(entry) ? [full] : [];
  });
}

/** Direct `updateSettings(` calls per file, comments stripped. */
function directCalls(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of sourceFiles(SRC_DIR)) {
    const code = readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    const n = code.match(/\bupdateSettings\s*\(/g)?.length ?? 0;
    if (n > 0) counts[relative(SRC_DIR, file).split("\\").join("/")] = n;
  }
  return counts;
}

/** Files that import the raw `saveSettings` command, comments stripped. */
function rawSaveImporters(): string[] {
  return sourceFiles(SRC_DIR)
    .filter((file) => {
      const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      return [...code.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from/g)].some((m) =>
        /(^|[\s,])saveSettings\b/.test(m[1])
      );
    })
    .map((file) => relative(SRC_DIR, file).split("\\").join("/"))
    .sort();
}

describe("settings writers resolve against the latest document (#7038)", () => {
  it("no new direct updateSettings() call; use updateSettingsWith((s) => ({ ...s, x }))", () => {
    expect(directCalls()).toEqual(ALLOWED_DIRECT_CALLS);
  });

  it("no new raw saveSettings import; the layout write goes through updateSettingsWith (#7143)", () => {
    expect(rawSaveImporters()).toEqual([...ALLOWED_RAW_SAVE_IMPORTS].sort());
  });

  it("flags a snapshot write in the style it guards against", () => {
    const sample = "void updateSettings({ ...settings, theme: 'dark' });";
    expect(sample.match(/\bupdateSettings\s*\(/g)).toHaveLength(1);
    expect(
      "void updateSettingsWith((s) => ({ ...s }));".match(/\bupdateSettings\s*\(/g)
    ).toBeNull();
  });
});

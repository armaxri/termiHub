import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/**
 * The webview's `writeTextFile` truncates the target before it writes, so a
 * crash, a full disk or a dropped share leaves a partial file over the user's
 * previous one. A user-chosen file that matters goes through the backend's
 * atomic, verified save instead (`saveExportFile`, #7687; `saveBackupFile`,
 * #7671).
 *
 * Only files that are trivially re-created by running the action again may
 * still use `writeTextFile`. Each entry says why.
 */
const ALLOWED: Record<string, string> = {
  "app/src/components/LogViewer/LogViewer.tsx": "a log export, re-created from the log buffer",
  "app/src/components/NetworkTools/exportResults.ts": "network-tool results, re-run the tool",
  "app/src/components/Terminal/TerminalRegistry.tsx": "terminal output, saved again from the tab",
  "app/src/utils/cheatSheetPdf.ts": "the printable cheat sheet, generated on demand",
};

const SRC = "app/src";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    // The shared test setup mocks the plugin; it writes nothing.
    if (full.split(path.sep).join("/") === "app/src/test") return [];
    if (statSync(full).isDirectory()) return sourceFiles(full);
    if (!/\.tsx?$/.test(name) || /\.test\.tsx?$/.test(name)) return [];
    return [full.split(path.sep).join("/")];
  });
}

describe("writeTextFile guard (#7687)", () => {
  it("is used only for trivially re-creatable files", () => {
    const users = sourceFiles(SRC).filter((file) =>
      /\bwriteTextFile\b/.test(readFileSync(file, "utf8").replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, ""))
    );
    expect(users.filter((file) => !(file in ALLOWED))).toEqual([]);
  });

  it("names no allowed file that no longer uses it", () => {
    for (const file of Object.keys(ALLOWED)) {
      expect(readFileSync(file, "utf8"), file).toMatch(/\bwriteTextFile\b/);
    }
  });
});

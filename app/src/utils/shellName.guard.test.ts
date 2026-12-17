import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative, sep } from "path";
import { fileURLToPath } from "url";

/**
 * One name for a shell (#8045, design-system Rule 7: same look, one
 * implementation). A new tab read "zsh" while its status-bar chip read "Zsh"
 * because the tab title had its own formatter. Every surface that names a
 * shell now goes through `shellDisplayName` / `localShellDisplayName` in
 * `utils/shellLabels.ts`:
 *
 * - the tab title (local `Zsh`, agent `pi · Bash`), for tabs opened by hand
 *   and untitled workspace tabs;
 * - the status-bar chip;
 * - the recent-sessions title and the connection editor's derived name.
 *
 * No other source file carries its own shell-name table or reduces a shell
 * path to a program name.
 */

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(SRC_DIR, path), "utf8");

/** The files that name a shell, and the shared function each must use. */
const NAMING_SURFACES: { file: string; uses: RegExp }[] = [
  { file: "utils/defaultTabTitle.ts", uses: /\bshellDisplayName\(/ },
  { file: "store/slices/layoutSlice.ts", uses: /\bshellDisplayName\(/ },
  { file: "utils/workspaceLayout.ts", uses: /\bshellDisplayName\(/ },
  { file: "utils/localShellChip.ts", uses: /\blocalShellDisplayName\(/ },
  { file: "utils/sessionHistoryTitle.ts", uses: /\blocalShellDisplayName\(/ },
  { file: "components/ConnectionEditor/derivedName.ts", uses: /\blocalShellDisplayName\(/ },
];

/** Every non-test source file under `src/`, relative with `/` separators. */
function sourceFiles(dir = SRC_DIR): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    if (!/\.tsx?$/.test(name) || /\.(test|spec)\.tsx?$/.test(name)) return [];
    return [relative(SRC_DIR, path).split(sep).join("/")];
  });
}

describe("one display name per shell (#8045)", () => {
  it.each(NAMING_SURFACES)("$file names shells through shellLabels", ({ file, uses }) => {
    const source = read(file);
    expect(source).toMatch(/from "@\/utils\/shellLabels"/);
    expect(source).toMatch(uses);
  });

  it("keeps the shell-name table and the path-to-program step in shellLabels.ts only", () => {
    const offenders = sourceFiles().filter((file) => {
      if (file === "utils/shellLabels.ts") return false;
      const source = read(file);
      return /"Git Bash"|"PowerShell 7"|\.exe\$\//.test(source);
    });
    expect(offenders).toEqual([]);
  });
});

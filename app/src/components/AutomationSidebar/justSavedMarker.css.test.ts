/**
 * One just-saved mark for every list (#7954), and it never looks like a
 * selection (live review history-3, store-2, sidebar-2, workflow-3).
 *
 * It once tinted the row with the selection fill plus an accent bar, so two rows
 * read as selected at once. Then it was the accent bar alone, and the product
 * run found the saved row unmarked (#6700). Then it was the bar plus a wash,
 * drawn by Automations alone, and the bar still read as a second selection
 * (#7954). Now it is one shared row state in `ui/row.css`: a wash lighter than
 * the selection's, no bar, fading out. No list draws its own.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { dirname, join, relative } from "path";
import { fileURLToPath } from "url";

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(here, "../..");
const rowCss = readFileSync(join(here, "../ui/row.css"), "utf8");

/** The declarations of every rule whose selector list names `.ui-row--just-saved`. */
function justSavedRules(): string[] {
  return [...rowCss.matchAll(/([^{}]*ui-row--just-saved[^{}]*)\{([^}]*)\}/g)].map((m) => m[2]);
}

/** Every file under `dir` with one of the given extensions. */
function filesUnder(dir: string, extensions: readonly string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path, extensions));
    else if (extensions.some((ext) => entry.endsWith(ext))) out.push(path);
  }
  return out;
}

describe("the just-saved mark", () => {
  it("is a wash of its own token, the shared row state", () => {
    const body = justSavedRules().join("\n");
    expect(body).toMatch(/--ui-row-just-saved-wash:\s*var\(--bg-just-saved\)/);
    expect(body).toMatch(/background-image:\s*linear-gradient\(var\(--ui-row-just-saved-wash\)/);
  });

  it("has no leading bar and no selection fill", () => {
    for (const body of justSavedRules()) {
      expect(body).not.toMatch(/box-shadow|outline|border/);
      expect(body).not.toMatch(/--selected-row|--bg-selected|--ui-row-surface|background-color/);
    }
  });

  it("fades out, and only where motion is allowed", () => {
    expect(rowCss).toMatch(
      /@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.ui-row\.ui-row--just-saved\s*\{\s*animation: ui-row-just-saved 1s ease-out 2s forwards;/
    );
    expect(rowCss).toMatch(
      /@keyframes ui-row-just-saved\s*\{\s*to\s*\{\s*--ui-row-just-saved-wash: transparent;/
    );
  });

  it("is lighter than the selection's tint", () => {
    const vars = readFileSync(join(srcRoot, "styles/variables.css"), "utf8");
    const alpha = (token: string) =>
      Number(
        vars.match(
          new RegExp(`${token}:\\s*color-mix\\(in srgb, var\\(--accent-color\\) (\\d+)%`)
        )?.[1]
      );
    expect(alpha("--bg-just-saved")).toBeGreaterThan(0);
    expect(alpha("--bg-just-saved")).toBeLessThan(alpha("--bg-selected-hover"));
  });

  it("is drawn by ui/row.css alone: no list styles its own just-saved mark", () => {
    const offenders = filesUnder(srcRoot, [".css"])
      .filter((path) => !path.endsWith(join("components", "ui", "row.css")))
      // A selector naming a just-saved class, or a rule painting the token;
      // variables.css only defines the token.
      .filter((path) =>
        /[.\w-]just-saved[^{};]*\{|var\(--bg-just-saved\)/.test(readFileSync(path, "utf8"))
      )
      .map((path) => relative(srcRoot, path));
    expect(offenders).toEqual([]);
  });

  it("is set through the shared row state: no component adds its own class", () => {
    const offenders = filesUnder(srcRoot, [".tsx", ".ts"])
      .filter((path) => !/\.test\.tsx?$/.test(path))
      .filter((path) => !path.endsWith(join("components", "ui", "rowState.ts")))
      .filter((path) => /["'`][\w-]*--just-saved/.test(readFileSync(path, "utf8")))
      .map((path) => relative(srcRoot, path));
    expect(offenders).toEqual([]);
  });

  it("is driven by the one saved-row signal in every list that saves from an editor (#8029)", () => {
    const lists = {
      "components/Sidebar/useJustSavedTreeRows.ts":
        /useJustSavedRowOf\("connections"[\s\S]*useJustSavedRowOf\("agentConnections"/,
      "components/WorkspaceSidebar/WorkspaceSidebar.tsx": /useJustSavedRowOf\("workspaces"/,
      "components/ServicesSidebar/ServicesSidebar.tsx": /useJustSavedRowOf\(\s*"services"/,
      "components/NetworkTools/NetworkToolsSidebar.tsx": /useJustSavedRowOf\("monitors"/,
    };
    for (const [path, signal] of Object.entries(lists)) {
      expect(readFileSync(join(srcRoot, path), "utf8"), path).toMatch(signal);
    }
  });
});

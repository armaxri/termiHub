import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative, sep } from "path";
import { fileURLToPath } from "url";

/**
 * Quiet-outcome guard (#9498).
 *
 * "Say it once, where the user looks" (#9169, #9228) keeps a toast off screen
 * while the subject's own strip or row shows the outcome. The message must
 * still reach Recent notifications, so every such check feeds the toast's
 * `quiet` option (`toast.failure({ ..., quiet })`), the one shared helper.
 * A check that guards a bare `toast.dismiss` or `return` instead loses the
 * message once the strip is gone. So each call of a "showing on screen"
 * check below must be the value of `quiet`, never an `if` condition.
 */

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The checks that say the outcome already shows on screen, by the file defining them. */
const CHECKS: Record<string, string> = {
  outcomeSurfaceShowing: "components/Sidebar/outcomeSurface.ts",
  quietWhileShowing: "hooks/useHttpMonitorNotifications.ts",
  pluginShownInPlace: "store/shownInPlace.ts",
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== "node_modules" && name !== "test") sourceFiles(path, out);
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith(".d.ts")) {
      out.push(path);
    }
  }
  return out;
}

/** The statement around offset `at`: back to the last `;`, `{` or `}`, on to the next `;`. */
function statementAt(source: string, at: number): string {
  const start = Math.max(...[";", "{", "}"].map((c) => source.lastIndexOf(c, at))) + 1;
  const end = source.indexOf(";", at);
  return source.slice(start, end < 0 ? undefined : end);
}

/** Every call of `check` in the source files, outside its own definition, with its statement. */
function callSites(check: string, definedIn: string): { file: string; statement: string }[] {
  const sites: { file: string; statement: string }[] = [];
  const call = new RegExp(`\\b${check}\\(`, "g");
  for (const path of sourceFiles(SRC_DIR)) {
    const file = relative(SRC_DIR, path).split(sep).join("/");
    const source = readFileSync(path, "utf8").replace(/\/\/.*$/gm, "");
    for (const match of source.matchAll(call)) {
      const statement = statementAt(source, match.index);
      if (file === definedIn && new RegExp(`function\\s+${check}\\b`).test(statement)) continue;
      sites.push({ file, statement: statement.trim() });
    }
  }
  return sites;
}

/** Whether `statement` gives the check's answer to the toast's `quiet` option. */
function feedsQuiet(statement: string, check: string): boolean {
  return new RegExp(`\\bquiet\\s*[:=][^;]*\\b${check}\\(`).test(statement);
}

describe("quiet outcomes are recorded, not dropped (#9498)", () => {
  for (const [check, definedIn] of Object.entries(CHECKS)) {
    it(`every ${check}(...) call feeds a toast's quiet option`, () => {
      const sites = callSites(check, definedIn);
      expect(sites.length).toBeGreaterThan(0);
      const bare = sites
        .filter((s) => !feedsQuiet(s.statement, check))
        .map((s) => `${s.file}: ${s.statement.replace(/\s+/g, " ")}`);
      expect(bare).toEqual([]);
    });
  }

  it("flags a check that guards a bare dismiss or return", () => {
    const check = "outcomeSurfaceShowing";
    expect(
      feedsQuiet(`if (${check}("setup", agentId)) { toast.dismiss(id); return true`, check)
    ).toBe(false);
    expect(feedsQuiet(`if (${check}("setup", agentId)) return`, check)).toBe(false);
    expect(feedsQuiet(`quiet: ${check}("setup", agentId),`, check)).toBe(true);
    expect(feedsQuiet(`const quiet = id !== undefined && ${check}("update", id)`, check)).toBe(
      true
    );
  });
});

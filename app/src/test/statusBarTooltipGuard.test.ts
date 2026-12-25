// @vitest-environment node
/**
 * One tooltip system and one menu primitive in the status bar (#8716). Every
 * status-bar item explains itself through the shared `Tooltip` (via
 * `StatusBarTip` or `StatusBarMenu`), never a native `title=` on an element,
 * which looks different and opens after a different delay. Every chip with a
 * menu builds it with `StatusBarMenu`, so chips that look alike behave alike.
 * A component prop named `title` (a dialog's, an empty state's) is fine: only
 * lowercase, intrinsic elements are checked.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** The folders whose components render in the status bar. */
const STATUS_BAR_DIRS = ["components/StatusBar", "components/CredentialStoreIndicator"];

/** Every non-test component source under `dir` (relative to `src/`). */
function componentSources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(`${SRC}${dir}`)) {
    const rel = `${dir}/${name}`;
    if (statSync(`${SRC}${rel}`).isDirectory()) out.push(...componentSources(rel));
    else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) out.push(rel);
  }
  return out;
}

/** Source without comments, so a doc comment naming `title=` does not count. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/**
 * The native `title=` attributes in `source`: a `title=` whose nearest
 * opening tag before it is a lowercase (intrinsic) element.
 */
export function nativeTitles(source: string): string[] {
  const code = stripComments(source);
  const found: string[] = [];
  for (const match of code.matchAll(/\stitle=/g)) {
    const before = code.slice(0, match.index);
    const tags = [...before.matchAll(/<([A-Za-z][\w.]*)/g)];
    const tag = tags[tags.length - 1]?.[1];
    if (tag && /^[a-z]/.test(tag)) {
      const line = before.split("\n").length;
      found.push(`line ${line}: <${tag} title=…>`);
    }
  }
  return found;
}

describe("status bar: one tooltip system (#8716)", () => {
  const files = STATUS_BAR_DIRS.flatMap(componentSources);

  it("finds the status-bar components", () => {
    expect(files).toContain("components/StatusBar/StatusBar.tsx");
    expect(files).toContain("components/CredentialStoreIndicator/CredentialStoreIndicator.tsx");
  });

  it("puts no native title= on any element", () => {
    const offenders = files.flatMap((file) =>
      nativeTitles(readFileSync(`${SRC}${file}`, "utf8")).map((hit) => `${file} ${hit}`)
    );
    expect(offenders).toEqual([]);
  });

  it("builds every chip menu with StatusBarMenu", () => {
    const offenders = files.filter(
      (file) =>
        !file.endsWith("/StatusBarMenu.tsx") &&
        /<DropdownMenuRoot\b/.test(readFileSync(`${SRC}${file}`, "utf8"))
    );
    expect(offenders).toEqual([]);
  });

  it("catches a native title and leaves a component's title prop alone", () => {
    expect(nativeTitles('<span\n  className="x"\n  title={tip}\n>')).toEqual([
      "line 3: <span title=…>",
    ]);
    expect(nativeTitles('<Modal open title="Processes">')).toEqual([]);
    expect(nativeTitles("// a native title= is banned\n<b>")).toEqual([]);
  });
});

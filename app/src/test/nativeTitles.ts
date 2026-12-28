/**
 * Finds native `title=` attributes in component source, for the guards that
 * keep a surface on the one shared `Tooltip`: the status bar (#8716), the tab
 * strip (#9751) and the palette, shortcut lists and Settings (#9779). A
 * native title looks different from the themed tooltip, opens after a
 * different delay, is not reachable by focus, and shows over every descendant
 * without a title of its own, so it stacks on top of a child's shared
 * tooltip. A component prop named `title` (a dialog's, an empty state's) is
 * fine: only lowercase, intrinsic elements count, plus the components a guard
 * names as forwarding `title` to the DOM.
 */
import { readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The `app/src/` folder, with a trailing slash. */
export const SRC = fileURLToPath(new URL("..", import.meta.url));

/** Every non-test component source under `dir` (relative to `src/`). */
export function componentSources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(`${SRC}${dir}`)) {
    const rel = `${dir}/${name}`;
    if (statSync(`${SRC}${rel}`).isDirectory()) out.push(...componentSources(rel));
    else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) out.push(rel);
  }
  return out;
}

/**
 * Source without comments, so a doc comment naming `title=` does not count. A
 * block comment keeps its line breaks, so reported lines still match the file.
 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ""))
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/**
 * Source without the self-closing elements passed as a prop value
 * (`icon={<Download size={…} />}`), so the tag a `title=` belongs to is the
 * element whose props hold it, not an icon among them.
 */
function stripElementProps(code: string): string {
  // One self-closing element, alone or as a branch of a condition
  // (`icon={restart ? <RotateCcw … /> : <RefreshCw … />}`).
  const element = String.raw`<[A-Za-z][\w.]*(?:[^<>]|\{[^{}]*\})*\/>`;
  const value = new RegExp(
    String.raw`=\{\s*(?:[^{}<>?]*\?\s*)?${element}\s*(?::\s*${element}\s*)?\}`,
    "g"
  );
  return code.replace(value, (m) =>
    // Keep the line count, so reported lines still match the file.
    m.replace(/[^\n]/g, " ")
  );
}

/**
 * The native `title=` attributes in `source`: a `title=` whose nearest
 * opening tag before it is a lowercase (intrinsic) element, or one of
 * `forwarding`, components that pass `title` on to the DOM (the shared
 * `Button` does: its hint is its `tooltip` prop).
 */
export function nativeTitles(source: string, forwarding: ReadonlyArray<string> = []): string[] {
  const code = stripElementProps(stripComments(source));
  const found: string[] = [];
  for (const match of code.matchAll(/\stitle=/g)) {
    const before = code.slice(0, match.index);
    const tags = [...before.matchAll(/<([A-Za-z][\w.]*)/g)];
    const tag = tags[tags.length - 1]?.[1];
    if (tag && (/^[a-z]/.test(tag) || forwarding.includes(tag))) {
      const line = before.split("\n").length;
      found.push(`line ${line}: <${tag} title=…>`);
    }
  }
  return found;
}

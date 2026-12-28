/**
 * Finds native `title=` tooltips in component sources, for the guards that
 * keep every hover hint on the shared `Tooltip` (#8716, #9779). A native
 * tooltip looks different, opens after a different delay and never shows on
 * keyboard focus.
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

/** Source without comments, so a doc comment naming `title=` does not count. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/**
 * Source without the self-closing elements passed as a prop value
 * (`icon={<Download size={…} />}`), so the tag a `title=` belongs to is the
 * element whose props hold it, not an icon among them.
 */
function stripElementProps(code: string): string {
  return code.replace(/=\{\s*<[A-Za-z][\w.]*(?:[^<>]|\{[^{}]*\})*\/>\s*\}/g, (m) =>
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

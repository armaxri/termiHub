/**
 * Finds native `title=` attributes in component source, for the guards that
 * keep a surface on the one shared `Tooltip` (#8716, #9751). A native title
 * looks different from the themed tooltip, opens after a different delay, is
 * not reachable by focus, and shows over every descendant without a title of
 * its own, so it stacks on top of a child's shared tooltip. A component prop
 * named `title` (a dialog's, an empty state's) is fine: only lowercase,
 * intrinsic elements count.
 */
import { readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** `app/src/`, with a trailing slash. */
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

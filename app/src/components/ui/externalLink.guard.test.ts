// @vitest-environment node
/**
 * Every action that opens the browser says so the same way (#9112): a Button
 * or menu row whose click reaches one of the browser openers sets
 * `opensExternal`, which draws the shared `ExternalMark` (trailing arrow +
 * "(opens in browser)"). A hand-drawn glyph, or none, is how About, Help and
 * the update screens drifted apart.
 *
 * The guard reads each `<Button …>` / `<MenuItem …>` opening tag in the app's
 * production components, takes its `onClick` / `onSelect`, follows a handler
 * defined in the same file (`onClick={handleX}`, `() => perform(id)`) one level,
 * and flags the element when that code calls an opener without `opensExternal`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../..", import.meta.url));

/** The functions that open a page in the browser. */
const OPENER =
  /\b(?:openHelpUrl|openDocumentation|openReleaseNotes|openExternalUrl|safeOpenExternal|openUpdateDownloads)\b/;

/** The elements that take `opensExternal`. */
const TAGS = ["Button", "MenuItem"];

/** Production `.tsx` files under app/src, relative to it. */
function productionSources(dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules") continue;
      out.push(...productionSources(full));
    } else if (name.endsWith(".tsx") && !/\.test\.tsx$/.test(name)) {
      out.push(path.relative(SRC, full));
    }
  }
  return out;
}

/** Index just past the bracket that closes the one at `open` (`{`/`(`), or -1. */
function matchClose(text: string, open: number): number {
  const pairs: Record<string, string> = { "{": "}", "(": ")" };
  const stack: string[] = [];
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c in pairs) stack.push(pairs[c]);
    else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return i + 1;
    }
  }
  return -1;
}

/** The source of every `<Tag …>` opening tag in `text` (attributes only). */
function openingTags(text: string, tag: string): string[] {
  const found: string[] = [];
  const open = new RegExp(`<${tag}\\b`, "g");
  let match: RegExpExecArray | null;
  while ((match = open.exec(text))) {
    let i = match.index + tag.length + 1;
    while (i < text.length && text[i] !== ">") {
      if (text[i] === "{") {
        const end = matchClose(text, i);
        if (end === -1) break;
        i = end;
      } else i++;
    }
    found.push(text.slice(match.index, i + 1));
  }
  return found;
}

/** The `{…}` value of attribute `name` in an opening tag, or null. */
function attribute(tag: string, name: string): string | null {
  const at = tag.search(new RegExp(`\\s${name}=\\{`));
  if (at === -1) return null;
  const open = tag.indexOf("{", at);
  const end = matchClose(tag, open);
  return end === -1 ? null : tag.slice(open, end);
}

/** The body of a function `name` defined in `text` (`const name = …` / `function name(`). */
function localBody(text: string, name: string): string {
  const def = new RegExp(`(?:const|let)\\s+${name}\\s*=|function\\s+${name}\\s*\\(`).exec(text);
  if (!def) return "";
  const brace = text.indexOf("{", def.index);
  const semi = text.indexOf(";", def.index);
  // `const f = () => expr;` has no body braces before its semicolon.
  if (brace === -1 || (semi !== -1 && semi < brace)) return text.slice(def.index, semi);
  const end = matchClose(text, brace);
  return text.slice(def.index, end === -1 ? undefined : end);
}

/** The code an action runs: its handler plus any same-file function it calls. */
function actionCode(text: string, handler: string): string {
  const called = [...handler.matchAll(/\b([a-zA-Z_]\w*)\b/g)].map((m) => m[1]);
  return [handler, ...new Set(called)]
    .map((name, i) => (i === 0 ? name : localBody(text, name)))
    .join("\n");
}

/**
 * The opening tags in `text` whose click opens the browser but that do not set
 * `opensExternal`.
 */
function rawExternalActions(text: string): string[] {
  return TAGS.flatMap((tag) => openingTags(text, tag)).filter((open) => {
    const handler = attribute(open, "onClick") ?? attribute(open, "onSelect");
    if (!handler || !OPENER.test(actionCode(text, handler))) return false;
    return !/\sopensExternal\b/.test(open);
  });
}

/** Every opening tag in `text` whose click opens the browser. */
function externalActions(text: string): string[] {
  return TAGS.flatMap((tag) => openingTags(text, tag)).filter((open) => {
    const handler = attribute(open, "onClick") ?? attribute(open, "onSelect");
    return !!handler && OPENER.test(actionCode(text, handler));
  });
}

const SOURCES = productionSources().map((file) => ({
  file,
  text: readFileSync(path.join(SRC, file), "utf8"),
}));

describe("actions that open the browser set opensExternal (#9112)", () => {
  it("flags a raw external link: inline, through a handler, and on a menu row", () => {
    const raw = `
      const handleGitHub = async () => {
        await openExternalUrl(GITHUB_URL);
      };
      export function X() {
        return (
          <>
            <Button onClick={() => openHelpUrl(URL)} data-testid="a">A</Button>
            <Button variant="secondary" onClick={handleGitHub} data-testid="b">B</Button>
            <MenuItem onSelect={() => runHelpAction(openDocumentation)}>Docs</MenuItem>
            <Button onClick={() => setOpen(true)}>Not a link</Button>
          </>
        );
      }`;
    expect(rawExternalActions(raw)).toHaveLength(3);
    const marked = raw.replace(/onClick=|onSelect=/g, (m) => `opensExternal ${m}`);
    expect(rawExternalActions(marked)).toEqual([]);
  });

  it("finds the browser-opening actions of About, Help and the update screens", () => {
    const files = SOURCES.filter(({ text }) => externalActions(text).length > 0).map(({ file }) =>
      file.split(path.sep).join("/")
    );
    expect(files).toEqual(
      expect.arrayContaining([
        "components/Settings/AboutSettings.tsx",
        "components/ActivityBar/ActivityBar.tsx",
        "components/Help/ReportProblemDialog.tsx",
        "components/UpdateNotification/OpenUpdateDownloadsButton.tsx",
      ])
    );
  });

  it("no production Button or menu row opens the browser without opensExternal", () => {
    const offenders = SOURCES.flatMap(({ file, text }) =>
      rawExternalActions(text).map((open) => `${file}: ${open.split("\n").slice(0, 3).join(" ")}`)
    );
    expect(offenders).toEqual([]);
  });
});

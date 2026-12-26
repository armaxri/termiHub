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
 *
 * Two more places open the browser without those primitives (#9137), and the
 * guard covers them the same way:
 * - a palette command (an object literal with a `run:`) whose `run` reaches an
 *   opener must set `opensExternal: true`, which its row draws as the mark;
 * - an inline `<a>` link (release notes) whose click reaches an opener must
 *   draw `<ExternalMark />` inside the link.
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

/** Production `.tsx` (or, with `withTs`, also `.ts`) files under app/src, relative to it. */
function productionSources(dir = SRC, withTs = false): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules") continue;
      out.push(...productionSources(full, withTs));
    } else if (
      (name.endsWith(".tsx") || (withTs && name.endsWith(".ts") && !name.endsWith(".d.ts"))) &&
      !/\.test\.tsx?$/.test(name)
    ) {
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

/** Index of the `,` / closing bracket that ends the expression starting at `start`. */
function expressionEnd(text: string, start: number): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") {
      if (depth === 0) return i;
      depth--;
    } else if (c === "," && depth === 0) return i;
  }
  return text.length;
}

/** Index of the `{` that opens the object literal around `at`, or -1. */
function enclosingBrace(text: string, at: number): number {
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    const c = text[i];
    if (c === "}" || c === ")" || c === "]") depth++;
    else if (c === "(" || c === "[") depth--;
    else if (c === "{") {
      if (depth === 0) return i;
      depth--;
    }
  }
  return -1;
}

/**
 * The palette commands in `text` (object literals with a `run:`) whose `run`
 * opens the browser but that do not set `opensExternal: true` (#9137).
 */
function rawExternalCommands(text: string): string[] {
  const found: string[] = [];
  const run = /(?:^|[\s{,])run:\s*/g;
  let match: RegExpExecArray | null;
  while ((match = run.exec(text))) {
    const start = match.index + match[0].length;
    const value = text.slice(start, expressionEnd(text, start));
    if (!OPENER.test(actionCode(text, value))) continue;
    const open = enclosingBrace(text, match.index + 1);
    if (open === -1) continue;
    const end = matchClose(text, open);
    const object = text.slice(open, end === -1 ? undefined : end);
    if (!/\bopensExternal:\s*true\b/.test(object)) found.push(object);
  }
  return found;
}

/**
 * The inline `<a>` links in `text` whose click opens the browser but that do
 * not draw `<ExternalMark />` inside the link (#9137).
 */
function rawExternalAnchors(text: string): string[] {
  const found: string[] = [];
  const open = /<a\b/g;
  let match: RegExpExecArray | null;
  while ((match = open.exec(text))) {
    const tag = openingTags(text.slice(match.index), "a")[0];
    const handler = attribute(tag, "onClick");
    if (!handler || !OPENER.test(actionCode(text, handler))) continue;
    const close = text.indexOf("</a>", match.index + tag.length);
    const element = text.slice(match.index, close === -1 ? undefined : close + 4);
    if (!/<ExternalMark\b/.test(element)) found.push(element);
  }
  return found;
}

const SOURCES = productionSources().map((file) => ({
  file,
  text: readFileSync(path.join(SRC, file), "utf8"),
}));

/** Production `.ts` and `.tsx` files: palette commands are defined in either. */
const ALL_SOURCES = productionSources(SRC, true).map((file) => ({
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

describe("palette commands and inline links that open the browser say so (#9137)", () => {
  it("flags a palette command whose run opens the browser without opensExternal", () => {
    const raw = `
      const openGuide = () => openExternalUrl(GUIDE);
      export const commands = [
        { id: "docs", label: "Documentation", run: () => runHelpAction(openDocumentation) },
        {
          id: "guide",
          label: "Guide",
          aliases: ["Help"],
          run: openGuide,
        },
        { id: "about", label: "About", run: () => store().openOverlayView("about") },
      ];`;
    expect(rawExternalCommands(raw)).toHaveLength(2);
    const marked = raw.replace(/run:/g, "opensExternal: true, run:");
    expect(rawExternalCommands(marked)).toEqual([]);
  });

  it("flags an inline link that opens the browser without the shared mark", () => {
    const raw = `
      async function openLink(href: string) {
        await safeOpenExternal(href);
      }
      export function Notes() {
        return (
          <p>
            <a className="x" href={href} onClick={(e) => { e.preventDefault(); void openLink(href); }}>
              {text}
            </a>
            <a href="#top" onClick={() => scrollTo(0)}>Top</a>
          </p>
        );
      }`;
    expect(rawExternalAnchors(raw)).toHaveLength(1);
    const marked = raw.replace("{text}", "{text}<ExternalMark />");
    expect(rawExternalAnchors(marked)).toEqual([]);
  });

  it("finds the palette's Documentation and Release notes, and the release-notes links", () => {
    const commandFiles = ALL_SOURCES.filter(({ text }) =>
      /(?:^|[\s{,])run:[^,\n]*\b(?:openDocumentation|openReleaseNotes)\b/.test(text)
    ).map(({ file }) => file.split(path.sep).join("/"));
    expect(commandFiles).toContain("services/appCommands.ts");
    const notes = ALL_SOURCES.find(
      ({ file }) =>
        file.split(path.sep).join("/") === "components/UpdateNotification/ReleaseNotes.tsx"
    )!;
    expect(notes.text).toMatch(/<a\b[^]*onClick=/);
  });

  it("no production palette command opens the browser without opensExternal", () => {
    const offenders = ALL_SOURCES.flatMap(({ file, text }) =>
      rawExternalCommands(text).map(
        (object) => `${file}: ${object.split("\n").slice(0, 4).join(" ")}`
      )
    );
    expect(offenders).toEqual([]);
  });

  it("no production inline link opens the browser without the shared mark", () => {
    const offenders = ALL_SOURCES.flatMap(({ file, text }) =>
      rawExternalAnchors(text).map(
        (element) => `${file}: ${element.split("\n").slice(0, 3).join(" ")}`
      )
    );
    expect(offenders).toEqual([]);
  });
});

// @vitest-environment node
/**
 * No native tooltips on the terminal surface (#9861): the link hover, the
 * command and automation marks, the Latest output pill, the session-end
 * banner's Reconnect, the reconnect strip, the connect-failure copy buttons
 * and the serial menu rows. Every hover hint there goes through the shared
 * `Tooltip`: a button through its `tooltip` prop, a menu row through its
 * `hint` or `description`, and the xterm output (links, marks) through the
 * terminal's one hover tooltip (`services/terminalHoverTip`). A native
 * `title=` opens late, in the OS style, never on keyboard focus, and in
 * WKWebView often not at all. `Button` and the menu rows forward a `title`
 * to the DOM, so a `title=` on them counts as native too. A component's own
 * `title` prop (a dialog's, an empty state's, a row's name) is fine.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SRC, componentSources, nativeTitles } from "./nativeTitles";

/** The folders checked. */
const DIRS = ["components/Terminal"];

/** Components that forward `title` to the DOM as a native tooltip. */
const FORWARDING = ["Button", "MenuItem", "MenuCheckboxItem", "MenuRadioItem"];

/** The plain modules that draw into xterm's DOM (links, decorations). */
const DOM_MODULES = ["services/commandMarks.ts", "services/terminalHoverTip.ts"];

/** Every non-test `.ts` module under `dir` (relative to `src/`). */
function moduleSources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(`${SRC}${dir}`)) {
    const rel = `${dir}/${name}`;
    if (statSync(`${SRC}${rel}`).isDirectory()) out.push(...moduleSources(rel));
    else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) out.push(rel);
  }
  return out;
}

/** The native titles of `file`, each prefixed with the file. */
function offendersIn(file: string): string[] {
  return nativeTitles(readFileSync(`${SRC}${file}`, "utf8"), FORWARDING).map(
    (hit) => `${file} ${hit}`
  );
}

/** A title set on a DOM node from code: `el.title = …` or `setAttribute("title", …)`. */
function domTitlesIn(file: string): string[] {
  const lines = readFileSync(`${SRC}${file}`, "utf8").split("\n");
  return lines.flatMap((line, i) =>
    /\.title\s*=[^=]|setAttribute\(\s*["']title["']/.test(line.replace(/\/\/.*$/, ""))
      ? [`${file} line ${i + 1}: ${line.trim()}`]
      : []
  );
}

describe("terminal surface: no native tooltips (#9861)", () => {
  const files = DIRS.flatMap(componentSources);
  const modules = [...DIRS.flatMap(moduleSources), ...DOM_MODULES];

  it("finds the components and modules", () => {
    expect(files).toContain("components/Terminal/LatestOutputPill.tsx");
    expect(files).toContain("components/Terminal/TerminalViewModeBanner.tsx");
    expect(files).toContain("components/Terminal/TerminalReconnectStrip.tsx");
    expect(files).toContain("components/Terminal/ConnectFailure.tsx");
    expect(files).toContain("components/Terminal/SerialLineMenuItems.tsx");
    expect(modules).toContain("components/Terminal/terminalLinks.ts");
    expect(modules).toContain("components/Terminal/automationMarkDecorations.ts");
    expect(modules).toContain("services/commandMarks.ts");
  });

  it("puts no native title= on an element, a Button or a menu row", () => {
    const offenders = files.flatMap(offendersIn);
    expect(offenders).toEqual([]);
  });

  it("sets no title on the terminal's DOM from code", () => {
    const offenders = modules.flatMap(domTitlesIn);
    expect(offenders).toEqual([]);
  });

  it("sees a title= on a Button whose icon is chosen by a condition", () => {
    const source = `
      <Button
        icon={restart ? <RotateCcw size={1} /> : <RefreshCw size={1} />}
        title="Start a new session"
      />`;
    expect(nativeTitles(source, FORWARDING)).toHaveLength(1);
  });
});

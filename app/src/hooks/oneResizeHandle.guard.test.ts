// @vitest-environment node
/**
 * One resize handle (#10050). The split view's dividers, the sidebar's edge,
 * the sidebar sections' separator and the Transfers panel's top edge were three
 * implementations with three looks. The pixel and share edges are now the
 * shared `useDragResize`, the split dividers are react-resizable-panels'
 * Separator, and all of them wear `.resize-handle` (App.css). Every edge
 * renders the one `ResizeHandle` (components/ui, #10068), which owns the class,
 * the hint and names the double-click. This guard scans the production sources
 * so no component grows its own handle again.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("..", import.meta.url));
/** The one hook allowed to drive a drag resize. */
const HOOK = path.join("hooks", "useDragResize.ts");
/** The one stylesheet allowed to give a handle its resize cursor. */
const STYLES_FILE = "App.css";
/** The one component allowed to render a handle (#10068). */
const COMPONENT = path.join("components", "ui", "ResizeHandle.tsx");
/** Every docked edge, and the file that renders it. */
const EDGES = [
  "App.tsx",
  path.join("components", "Sidebar", "ConnectionList.tsx"),
  path.join("components", "TransferQueue", "TransferQueue.tsx"),
  path.join("components", "SplitView", "SplitView.tsx"),
];

/** Production files under app/src with one of `extensions`, relative to it. */
function productionFiles(extensions: RegExp, dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules") continue;
      out.push(...productionFiles(extensions, full));
    } else if (extensions.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(path.relative(SRC, full));
    }
  }
  return out;
}

const read = (file: string) => readFileSync(path.join(SRC, file), "utf8");
const SOURCES = productionFiles(/\.tsx?$/).map((file) => ({ file, text: read(file) }));
const STYLES = productionFiles(/\.css$/).map((file) => ({ file, text: read(file) }));

/** A resize cursor, the mark of a drag handle. */
const RESIZE_CURSOR = /\b(?:col|row|ns|ew|n|s|e|w)-resize\b/;

/** `text` without its comments, so prose about a handle is not a handle. */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/**
 * The marks of a hand-wired handle in a source file: the shared class, a
 * spread of `useDragResize`'s props, the library's `Separator` or the hint's
 * wording. Only `ResizeHandle` may carry them.
 */
function handWiredMarks(text: string): string[] {
  const code = stripComments(text);
  const marks: string[] = [];
  if (/(?<![\w-])resize-handle(?![\w-])/.test(code)) marks.push(".resize-handle class");
  if (/\{\s*\.\.\.[\w.]*handleProps\s*\}/.test(code)) marks.push("spread handleProps");
  if (/\bSeparator\b[^;]*from\s+["']react-resizable-panels["']/.test(code))
    marks.push("react-resizable-panels Separator");
  if (/Drag to resize/.test(code)) marks.push("resize hint text");
  return marks;
}

describe("one resize handle (#10050)", () => {
  it("finds the app's sources and stylesheets", () => {
    expect(SOURCES.length).toBeGreaterThan(100);
    expect(STYLES.length).toBeGreaterThan(20);
    expect(read(HOOK)).toMatch(/role: "separator"/);
  });

  it("sets a resize cursor only in the shared hook", () => {
    const offenders = SOURCES.filter(
      ({ file, text }) => file !== HOOK && RESIZE_CURSOR.test(text)
    ).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("gives a handle its resize cursor only in the shared .resize-handle styles", () => {
    const offenders = STYLES.filter(
      ({ file, text }) => file !== STYLES_FILE && RESIZE_CURSOR.test(text)
    ).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("renders a handle only in the shared ResizeHandle (#10068)", () => {
    const offenders = SOURCES.filter(({ file }) => file !== COMPONENT).flatMap(({ file, text }) =>
      handWiredMarks(text).map((mark) => `${file}: ${mark}`)
    );
    expect(offenders).toEqual([]);
  });

  it("renders every docked edge with ResizeHandle, naming its double-click", () => {
    const offenders = EDGES.flatMap((file) => {
      const uses = stripComments(read(file)).match(/<ResizeHandle\b[\s\S]*?\/>/g) ?? [];
      if (uses.length === 0) return [`${file}: no ResizeHandle`];
      return uses
        .filter((use) => !/\bdoubleClick="(even-out|toggle-size|reset)"/.test(use))
        .map(() => `${file}: a ResizeHandle without doubleClick`);
    });
    expect(offenders).toEqual([]);
  });

  it("catches a hand-wired handle", () => {
    expect(handWiredMarks(`<div className="resize-handle" {...handleProps} />`)).toEqual([
      ".resize-handle class",
      "spread handleProps",
    ]);
    expect(
      handWiredMarks(`<div className={\`resize-handle\${a ? " resize-handle--active" : ""}\`} />`)
    ).toEqual([".resize-handle class"]);
    expect(handWiredMarks(`<div {...resize.handleProps} />`)).toEqual(["spread handleProps"]);
    expect(handWiredMarks(`import { Group, Separator } from "react-resizable-panels";`)).toEqual([
      "react-resizable-panels Separator",
    ]);
    expect(handWiredMarks(`const HINT = "Drag to resize, double-click to even out.";`)).toEqual([
      "resize hint text",
    ]);
  });

  it("lets test ids, BEM classes and prose name a handle", () => {
    expect(
      handWiredMarks(
        [
          `// a resize-handle drag persists`,
          `/* the .resize-handle look */`,
          `<ResizeHandle className="split-view__resize-handle" data-testid="sidebar-resize-handle" />`,
          `import { Group, Panel } from "react-resizable-panels";`,
        ].join("\n")
      )
    ).toEqual([]);
  });
});

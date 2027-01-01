// @vitest-environment node
/**
 * One resize handle (#10050). The split view's dividers, the sidebar's edge,
 * the sidebar sections' separator and the Transfers panel's top edge were three
 * implementations with three looks. The pixel and share edges are now the
 * shared `useDragResize`, the split dividers are react-resizable-panels'
 * Separator, and all of them wear `.resize-handle` (App.css). This guard scans
 * the production sources so no component grows its own handle again.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("..", import.meta.url));
/** The one hook allowed to drive a drag resize. */
const HOOK = path.join("hooks", "useDragResize.ts");
/** The one stylesheet allowed to give a handle its resize cursor. */
const STYLES_FILE = "App.css";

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

  it("styles every split divider with the shared handle", () => {
    const split = read(path.join("components", "SplitView", "SplitView.tsx"));
    expect(split).toMatch(/className="resize-handle split-view__resize-handle"/);
  });
});

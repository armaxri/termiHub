// @vitest-environment node
/**
 * One drag handle (#9961). The grip a row is dragged by and takes the move
 * keys on is drawn by `ui/DragHandle.tsx` and the one `.ui-drag-handle` rule in
 * `ui/DragHandle.css`. Automation steps, layout designer tabs and shell
 * integration entries each drew their own copy before. This fails when a
 * component draws a grip of its own again.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../..", import.meta.url));
const PRIMITIVE = "components/ui/DragHandle.tsx";
const PRIMITIVE_CSS = "components/ui/DragHandle.css";

/** Every production file under app/src with one of `exts`, relative and with forward slashes. */
function files(exts: string[]): string[] {
  return (readdirSync(SRC, { recursive: true }) as string[])
    .map((f) => f.split(path.sep).join("/"))
    .filter(
      (f) =>
        exts.some((e) => f.endsWith(e)) &&
        !/\.test\.tsx?$/.test(f) &&
        !f.includes("node_modules") &&
        !f.startsWith("test/")
    );
}

function read(file: string): string {
  return readFileSync(path.join(SRC, file), "utf8");
}

/** The hand-built grip classes #9961 replaced. None may come back. */
const REPLACED = ["automation-step__grip", "layout-tab__grip", "shell-integration__grip"];

describe("one drag handle (#9961)", () => {
  const code = files([".ts", ".tsx"]);
  const css = files([".css"]);

  it("finds the app's sources and the primitive", () => {
    expect(code.length).toBeGreaterThan(100);
    expect(code).toContain(PRIMITIVE);
    expect(css).toContain(PRIMITIVE_CSS);
  });

  it("draws the grip glyph only in the primitive", () => {
    const offenders = code.filter(
      (f) => f !== PRIMITIVE && /\bGrip(Vertical|Horizontal)\b/.test(read(f))
    );
    expect(offenders).toEqual([]);
  });

  it("gives the grab cursor only to the primitive", () => {
    const offenders = css.filter(
      (f) => f !== PRIMITIVE_CSS && /cursor:\s*grab(bing)?\b/.test(read(f))
    );
    expect(offenders).toEqual([]);
  });

  it("keeps none of the replaced grip classes", () => {
    const offenders = [...code, ...css].filter((f) =>
      REPLACED.some((cls) => read(f).includes(cls))
    );
    expect(offenders).toEqual([]);
  });
});

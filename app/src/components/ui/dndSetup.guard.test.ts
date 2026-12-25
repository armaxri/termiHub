// @vitest-environment node
/**
 * One drag-and-drop setup (#8589). dnd-kit's defaults tell a screen reader to
 * "press the space bar" to pick up every draggable, which is false wherever no
 * keyboard sensor is registered (Space connects a row and activates a tab).
 * So every `DndContext` spreads the shared `useDndSetup` (`ui/dndSetup.ts`),
 * which ties the instructions to the sensors; sensors, instructions and
 * announcements are configured nowhere else; and every pointer-only
 * `useDraggable` / `useSortable` passes its attributes through
 * `pointerDragAttributes` (`ui/dragAttributes.ts`), so a row keeps its own role.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../..", import.meta.url));
/** The one file that configures dnd-kit's sensors and screen-reader text. */
const HELPER = path.join("components", "ui", "dndSetup.ts");

/** Production `.ts`/`.tsx` files under app/src, relative to it. */
function productionFiles(dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules") continue;
      out.push(...productionFiles(full));
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(path.relative(SRC, full));
    }
  }
  return out;
}

const SOURCES = productionFiles().map((file) => ({
  file,
  text: readFileSync(path.join(SRC, file), "utf8"),
}));

/** A `<DndContext` opening tag that does not start by spreading the shared setup. */
const BARE_CONTEXT = /<DndContext\b(?!\s*\{\.\.\.\w+\})/;
/** Sensor or screen-reader configuration of dnd-kit. */
const OWN_CONFIG =
  /\buseSensors?\(|\bKeyboardSensor\b|\bscreenReaderInstructions\b|\baccessibility=\{/;
/** A draggable hook call. */
const DRAGGABLE = /\buse(Draggable|Sortable)\(/;
/** A context that registers the keyboard sensor through the shared setup. */
const KEYBOARD_SETUP = /useDndSetup\(\{[^}]*\bkeyboard:/;

describe("one drag-and-drop setup (#8589)", () => {
  it("finds the app's sources, its contexts and the helper", () => {
    expect(SOURCES.length).toBeGreaterThan(100);
    expect(SOURCES.filter(({ text }) => /<DndContext\b/.test(text)).length).toBeGreaterThan(5);
    expect(SOURCES.some(({ file }) => file === HELPER)).toBe(true);
  });

  it("every DndContext spreads the shared useDndSetup", () => {
    const offenders = SOURCES.filter(
      ({ text }) =>
        /<DndContext\b/.test(text) &&
        (BARE_CONTEXT.test(text) || !/\buseDndSetup\(|\buseReorderDnd\(/.test(text))
    ).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("configures sensors and screen-reader text only in the helper", () => {
    const offenders = SOURCES.filter(
      ({ file, text }) => file !== HELPER && OWN_CONFIG.test(text)
    ).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("a pointer-only draggable passes its attributes through pointerDragAttributes", () => {
    const offenders = SOURCES.filter(
      ({ text }) =>
        DRAGGABLE.test(text) &&
        /\battributes\b/.test(text) &&
        !text.includes("pointerDragAttributes(") &&
        !KEYBOARD_SETUP.test(text)
    ).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("the guard's patterns catch a bare context and a hand-made sensor", () => {
    expect(BARE_CONTEXT.test("<DndContext sensors={sensors}>")).toBe(true);
    expect(BARE_CONTEXT.test("<DndContext\n  {...dnd}\n  onDragEnd={end}>")).toBe(false);
    expect(OWN_CONFIG.test("useSensors(useSensor(PointerSensor))")).toBe(true);
    expect(OWN_CONFIG.test("accessibility={{ container }}")).toBe(true);
  });
});

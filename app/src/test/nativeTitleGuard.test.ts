// @vitest-environment node
/**
 * No native tooltips in the command palette, the shortcut lists or Settings
 * (#9779). Every hover hint there goes through the shared `Tooltip`, or the
 * shared `Button`'s `tooltip` prop: a native `title=` opens late, in the OS
 * style, and never on keyboard focus. `Button` forwards a `title` to the DOM,
 * so a `title=` on it counts as native too. A component's own `title` prop (a
 * dialog's, an empty state's) is fine.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SRC, componentSources, nativeTitles } from "./nativeTitles";

/** The folders checked. */
const DIRS = ["components/CommandPalette", "components/KeyboardShortcuts", "components/Settings"];

/**
 * Components that forward `title` to the DOM as a native tooltip. `Badge`
 * spreads its props onto its `<span>`: its explanation goes in a shared
 * `Tooltip` around it, with `tabIndex={0}` (#9849).
 */
const FORWARDING = ["Button", "Badge"];

/** The native titles of `file`, each prefixed with the file. */
function offendersIn(file: string): string[] {
  return nativeTitles(readFileSync(`${SRC}${file}`, "utf8"), FORWARDING).map(
    (hit) => `${file} ${hit}`
  );
}

describe("palette, shortcut lists and Settings: no native tooltips (#9779)", () => {
  const files = DIRS.flatMap(componentSources);

  it("finds the components", () => {
    expect(files).toContain("components/CommandPalette/PaletteSearchField.tsx");
    expect(files).toContain("components/Settings/KeyboardSettings.tsx");
    expect(files).toContain("components/KeyboardShortcuts/ShortcutsOverlay.tsx");
  });

  it("puts no native title= on an element or a Button", () => {
    const offenders = files.flatMap(offendersIn);
    expect(offenders).toEqual([]);
  });

  it("catches a Button's title behind an icon prop, and leaves a Modal's alone", () => {
    const button = [
      "<Button",
      '  icon={<Download size={ICON_SIZE.sm} aria-hidden="true" />}',
      '  title="Save it"',
      ">",
    ].join("\n");
    expect(nativeTitles(button, FORWARDING)).toEqual(["line 3: <Button title=…>"]);
    expect(nativeTitles('<button\n  type="button"\n  title={hint}\n>')).toEqual([
      "line 3: <button title=…>",
    ]);
    expect(nativeTitles('<Modal open title="Processes">', FORWARDING)).toEqual([]);
    expect(nativeTitles('<EmptyState title="Nothing here" />', FORWARDING)).toEqual([]);
  });
});

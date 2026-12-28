// @vitest-environment node
/**
 * No native tooltips in the split view (#9917): the resize handles, the empty
 * window and welcome, the zoom overlay, the drop zones and the panel gates.
 * Every hover hint there goes through the shared `Tooltip`. A native `title=`
 * opens late, in the OS style, never on keyboard focus, and looks different
 * from the toolbar's split buttons beside it. `Button` forwards a `title` to
 * the DOM, and so does `Separator` from `react-resizable-panels` (the resize
 * handle), so a `title=` on either counts as native too. A component's own
 * `title` prop (a dialog's, an empty state's) is fine.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SRC, componentSources, nativeTitles } from "./nativeTitles";

/** The folders checked. */
const DIRS = ["components/SplitView"];

/** Components that forward `title` to the DOM as a native tooltip. */
const FORWARDING = ["Button", "Separator"];

describe("split view: no native tooltips (#9917)", () => {
  const files = DIRS.flatMap(componentSources);

  it("finds the split-view components", () => {
    expect(files).toContain("components/SplitView/SplitView.tsx");
    expect(files).toContain("components/SplitView/EmptyWindowState.tsx");
    expect(files).toContain("components/SplitView/ZoomOverlay.tsx");
    expect(files).toContain("components/SplitView/PanelDropZone.tsx");
  });

  it("puts no native title= on an element, a Button or a Separator", () => {
    const offenders = files.flatMap((file) =>
      nativeTitles(readFileSync(`${SRC}${file}`, "utf8"), FORWARDING).map((hit) => `${file} ${hit}`)
    );
    expect(offenders).toEqual([]);
  });

  it("counts a title= on a Separator as native", () => {
    const source = `
      <Separator
        id="handle"
        aria-label={label}
        title="Drag to resize"
      />`;
    expect(nativeTitles(source, FORWARDING)).toEqual(["line 5: <Separator title=…>"]);
  });

  it("reports the file's own line past a block comment", () => {
    const source = '/**\n * A doc comment.\n */\n<div title="x" />';
    expect(nativeTitles(source)).toEqual(["line 4: <div title=…>"]);
  });
});

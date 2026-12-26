// @vitest-environment node
/**
 * One "off with a reason" contract (#9023, docs/design-system.md ▸ "Disabled
 * states"). A control that is off and has a reason stays reachable by Tab or
 * the arrows, shows its reason on keyboard focus and speaks it as its
 * description: `Button`'s `disabledReason` for buttons, the menu rows'
 * `disabledReason` for menus.
 *
 * - No `<Tooltip>` may anchor on a `<span>` around a natively disabled
 *   `<Button>`: the span cannot take focus, so the reason never shows to a
 *   keyboard user.
 * - No menu row may be Radix-`disabled` and carry a `hint`: a hint on an off
 *   row is its reason, which belongs in `disabledReason`.
 * - Every Radix-`disabled` menu row (no reason) is counted per file below, so
 *   a new one has to choose: give it a `disabledReason`, or add it here
 *   because it has no reason to give (Paste with nothing copied, the current
 *   choice).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { radixDisabledRows, spanAnchoredDisabledButtons, stripComments } from "./offWithReason";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** Every non-test component source under `dir` (relative to `src/`). */
function sources(dir: string): string[] {
  return readdirSync(`${SRC}${dir}`).flatMap((name) => {
    const rel = dir ? `${dir}/${name}` : name;
    if (statSync(`${SRC}${rel}`).isDirectory()) return sources(rel);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [rel] : [];
  });
}

/**
 * Radix-`disabled` menu rows per file: rows that are off without a reason to
 * give (#9283 went through each). Lower a count when a row takes a
 * `disabledReason`. What is left is one of:
 *
 * - nothing to act on: Paste with nothing copied, Manage bookmarks… with none,
 *   Collapse / Expand all with no folders, a monitor not resolved yet, the
 *   serial lines before their first reading;
 * - the current choice or place: the folder a row is in, the current window,
 *   Move up on the first row and Move down on the last;
 * - a placeholder line whose label is the message: "No bookmarks yet",
 *   "Reading drives…", Processes on a host that cannot list them;
 * - a shared toolbar's drop-down entries, whose callers give no reason.
 */
const PLAIN_DISABLED_ROWS: Record<string, number> = {
  "components/AutomationEditor/StepRowMenu.tsx": 2,
  "components/Sidebar/ConnectionRowMenuItems.tsx": 1,
  "components/Sidebar/FileBookmarksMenu.tsx": 4,
  "components/Sidebar/FileBrowser.tsx": 1,
  "components/Sidebar/FileBrowserDrivePicker.tsx": 3,
  "components/Sidebar/FolderTreeMenu.tsx": 1,
  "components/Sidebar/MoveToFolderSubmenu.tsx": 2,
  "components/StatusBar/MonitorMenuItems.tsx": 2,
  "components/StatusBar/MonitoringRefreshSubmenu.tsx": 1,
  "components/StatusBar/StatusBar.tsx": 2,
  "components/Terminal/SerialLineMenuItems.tsx": 1,
  "components/Terminal/TabManagementMenu.tsx": 2,
  "components/Terminal/WindowPickerItems.tsx": 1,
  "components/ui/ResponsiveToolbar.tsx": 2,
  "components/ui/RowMenuItems.tsx": 2,
};

const files = sources("components").map((file) => ({
  file: `components/${file.slice("components/".length)}`,
  code: stripComments(readFileSync(`${SRC}${file}`, "utf8")),
}));

describe("off with a reason (#9023)", () => {
  it("finds the components", () => {
    expect(files.map((f) => f.file)).toContain("components/ui/Button.tsx");
  });

  it("anchors no tooltip on a span around a disabled Button", () => {
    const found = files.flatMap(({ file, code }) =>
      spanAnchoredDisabledButtons(code).map((line) => `${file}:${line}`)
    );
    expect(found).toEqual([]);
  });

  it("has no disabled menu row whose hint is its reason", () => {
    const found = files.flatMap(({ file, code }) =>
      radixDisabledRows(code)
        .filter((row) => row.hint)
        .map((row) => `${file}:${row.line}`)
    );
    expect(found).toEqual([]);
  });

  it("lists every plainly disabled menu row", () => {
    const counts: Record<string, number> = {};
    for (const { file, code } of files) {
      const n = radixDisabledRows(code).length;
      if (n > 0) counts[file] = n;
    }
    expect(counts).toEqual(PLAIN_DISABLED_ROWS);
  });
});

describe("the off-with-a-reason scanner", () => {
  it("catches a tooltip on a span around a disabled Button", () => {
    const code = `
      <Tooltip content={reason ?? "Next"} side="bottom">
        <span className="anchor">
          <Button icon={<X />} onClick={() => go(1 > 0)} disabled={off} aria-label="Next" />
        </span>
      </Tooltip>`;
    expect(spanAnchoredDisabledButtons(code)).toEqual([2]);
    expect(spanAnchoredDisabledButtons(code.replace("disabled={off}", ""))).toEqual([]);
  });

  it("tells a reasoned menu row from a plainly disabled one", () => {
    const code = `
      <MenuItem disabled={a} hint={why} onSelect={() => x()}>A</MenuItem>
      <MenuItem disabledReason={why} hint={why}>B</MenuItem>
      <MenuSubTrigger disabled>C</MenuSubTrigger>`;
    expect(radixDisabledRows(code)).toEqual([
      { line: 2, hint: true },
      { line: 4, hint: false },
    ]);
  });
});

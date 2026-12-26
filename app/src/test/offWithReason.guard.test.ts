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
 * give. Lower a count when a row takes a `disabledReason`.
 */
const PLAIN_DISABLED_ROWS: Record<string, number> = {
  "components/ActivityBar/ActivityBar.tsx": 1,
  "components/AutomationEditor/StepRowMenu.tsx": 2,
  "components/Plugins/PluginRow.tsx": 1,
  "components/Sidebar/AgentNode/AgentHeaderMenuItems.tsx": 2,
  "components/Sidebar/ConnectionRowMenuItems.tsx": 1,
  "components/Sidebar/FileBookmarksMenu.tsx": 4,
  "components/Sidebar/FileBrowser.tsx": 1,
  "components/Sidebar/FileBrowserActionMenu.tsx": 3,
  "components/Sidebar/FileBrowserDrivePicker.tsx": 3,
  "components/Sidebar/FileEntryMenuRows.tsx": 2,
  "components/Sidebar/FolderRowMenuItems.tsx": 3,
  "components/Sidebar/FolderTreeMenu.tsx": 1,
  "components/Sidebar/MoveToFolderSubmenu.tsx": 3,
  "components/SplitView/TerminalContextMenu.tsx": 3,
  "components/StatusBar/EditorStatusItems.tsx": 5,
  "components/StatusBar/MonitoringRefreshSubmenu.tsx": 1,
  "components/StatusBar/StatusBar.tsx": 4,
  "components/StatusBar/WorkspaceStatus.tsx": 1,
  "components/Terminal/SerialLineMenuItems.tsx": 1,
  "components/Terminal/TabManagementMenu.tsx": 2,
  "components/Terminal/WindowPickerItems.tsx": 1,
  "components/TransferView/PaneRowMenu.tsx": 2,
  "components/WorkspaceSidebar/WorkspaceListItem.tsx": 2,
  "components/ui/ResponsiveToolbar.tsx": 4,
  "components/ui/RowMenuItems.tsx": 7,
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

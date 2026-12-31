// @vitest-environment node
/**
 * No native tooltips anywhere in the File browser and the Transfers panel
 * (#9874, #9919): the path bar and its breadcrumbs, the host line, the
 * bookmarks menu and dialog, the "…" menu's folder label, the file rows and
 * their Modified cell (shared with the transfer view's panes and the remote
 * desktop's folder rows), the Owner, Permissions and Symlink dialogs, the
 * file list, the transfer view and the transfer rows. Every hover
 * hint there goes through the shared `Tooltip` (a cut text through `CutName`'s
 * or `TruncatedText`'s, an off control through the shared `Button`'s
 * `disabledReason`): a native `title=` opens late, in the OS style, never on
 * keyboard focus, never on a disabled button in WebKit, and stacks on a
 * child's own tooltip (the path bar's `<nav>` title sat around every crumb's).
 * `Button`, `MenuItem`, `MenuLabel` and `Input` pass a `title` on to the DOM,
 * so a `title=` on them counts as native too. A component's own `title` prop
 * (a dialog's, an empty state's) is fine.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SRC, componentSources, nativeTitles } from "./nativeTitles";

/**
 * The file browser's own sources in the Sidebar folder: every `File…` and
 * `fileBrowser…` component, its attribute dialogs and their hook (#9919).
 */
const FILE_BROWSER = componentSources("components/Sidebar").filter((file) =>
  /\/(File[A-Z]|fileBrowser|useFile|OwnerDialog|PermissionsDialog|SymlinkDialog)[^/]*\.tsx$/.test(
    file
  )
);

/** The folders that belong to the file browser and the Transfers panel as a whole. */
const DIRS = ["components/FileList", "components/TransferView", "components/TransferQueue"];

/** Components that forward `title` to the DOM as a native tooltip. */
const FORWARDING = ["Button", "MenuItem", "MenuLabel", "Input"];

/** The native titles of `file`, each prefixed with the file. */
function offendersIn(file: string): string[] {
  return nativeTitles(readFileSync(`${SRC}${file}`, "utf8"), FORWARDING).map(
    (hit) => `${file} ${hit}`
  );
}

describe("File browser and Transfers: no native tooltips (#9874, #9919)", () => {
  const files = [...FILE_BROWSER, ...DIRS.flatMap(componentSources)];

  it("finds the components", () => {
    expect(files).toContain("components/Sidebar/FileBrowserBreadcrumbs.tsx");
    expect(files).toContain("components/Sidebar/FileBrowserPathBar.tsx");
    expect(files).toContain("components/Sidebar/FileBrowserHostLabel.tsx");
    expect(files).toContain("components/Sidebar/FileBrowserActions.tsx");
    expect(files).toContain("components/Sidebar/FileBookmarksMenu.tsx");
    expect(files).toContain("components/Sidebar/FileBookmarksDialog.tsx");
    expect(files).toContain("components/TransferQueue/TransferQueue.tsx");
    expect(files).toContain("components/TransferQueue/TransferEntry.tsx");
    expect(files).toContain("components/Sidebar/FileRowCells.tsx");
    expect(files).toContain("components/Sidebar/FileRowSymlinkTarget.tsx");
    expect(files).toContain("components/Sidebar/FileMoveConflictDialog.tsx");
    expect(files).toContain("components/Sidebar/OwnerDialog.tsx");
    expect(files).toContain("components/Sidebar/PermissionsDialog.tsx");
    expect(files).toContain("components/Sidebar/SymlinkDialog.tsx");
    expect(files).toContain("components/Sidebar/useFileAttributeDialogs.tsx");
    expect(files).toContain("components/FileList/FileListRow.tsx");
    expect(files).toContain("components/TransferView/TransferPane.tsx");
  });

  it("counts a title= on a menu row or a field as native", () => {
    const menu = ["<MenuItem", '  title="/home"', ">", "x</MenuItem>"].join("\n");
    expect(nativeTitles(menu, FORWARDING)).toEqual(["line 2: <MenuItem title=…>"]);
  });

  it("puts no native title= on an element, a Button, a menu row or a field", () => {
    const offenders = files.flatMap(offendersIn);
    expect(offenders).toEqual([]);
  });
});

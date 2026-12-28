// @vitest-environment node
/**
 * No native tooltips in the connection surfaces (#9896): the connection
 * editor (its "Fill from ~/.ssh/config" buttons, Copy details, the icon and
 * colour pickers), the DynamicForm list rows, the password and
 * keyboard-interactive prompts, the agent version badge, the agent update
 * banner and the Sidebar (Fleet onboard and the rest). Every hover hint there
 * goes through the shared `Tooltip` (a cut text through `CutName`'s or
 * `TruncatedText`'s, a control through the shared `Button`'s `tooltip`): a
 * native `title=` opens late, in the OS style, never on keyboard focus, and
 * stacks on a child's own tooltip. `Button`, `MenuItem`, `MenuLabel`,
 * `Input` and `Badge` pass a `title` on to the DOM, so a `title=` on them
 * counts as native too. A component's own `title` prop (a dialog's, an empty state's) is fine.
 * The File browser's Sidebar files have their own guard (#9874).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SRC, componentSources, nativeTitles } from "./nativeTitles";

/** The folders checked. */
const DIRS = [
  "components/ConnectionEditor",
  "components/DynamicForm",
  "components/PasswordPrompt",
  "components/AgentVersionBadge",
  "components/AgentUpdateBanner",
  "components/Sidebar",
];

/**
 * The File browser's own Sidebar sources: its header and bookmarks, guarded
 * by #9874's guard, and its file rows and file dialogs, tracked apart.
 */
const FILE_BROWSER =
  /\/(FileBrowser|FileBookmarks|fileBrowser|FileRow|OwnerDialog|PermissionsDialog|SymlinkDialog)[^/]*\.tsx$/;

/** Components that forward `title` to the DOM as a native tooltip. */
const FORWARDING = ["Button", "MenuItem", "MenuLabel", "Input", "Badge"];

/** The native titles of `file`, each prefixed with the file. */
function offendersIn(file: string): string[] {
  return nativeTitles(readFileSync(`${SRC}${file}`, "utf8"), FORWARDING).map(
    (hit) => `${file} ${hit}`
  );
}

describe("Connection surfaces: no native tooltips (#9896)", () => {
  const files = DIRS.flatMap(componentSources).filter((file) => !FILE_BROWSER.test(file));

  it("finds the components", () => {
    expect(files).toContain("components/ConnectionEditor/ConnectionEditor.tsx");
    expect(files).toContain("components/ConnectionEditor/IconColorField.tsx");
    expect(files).toContain("components/DynamicForm/DynamicField.tsx");
    expect(files).toContain("components/PasswordPrompt/PasswordPrompt.tsx");
    expect(files).toContain("components/AgentVersionBadge/AgentVersionBadge.tsx");
    expect(files).toContain("components/AgentUpdateBanner/AgentUpdateBanner.tsx");
    expect(files).toContain("components/Sidebar/FleetOnboardDialog.tsx");
  });

  it("leaves the File browser to its own guard", () => {
    expect(files).not.toContain("components/Sidebar/FileBrowserPathBar.tsx");
    expect(files).not.toContain("components/Sidebar/FileRowCells.tsx");
  });

  it("counts a title= on a Badge as native", () => {
    const badge = ['<Badge mono title="v1">', "v1</Badge>"].join("\n");
    expect(nativeTitles(badge, FORWARDING)).toEqual(["line 1: <Badge title=…>"]);
  });

  it("puts no native title= on an element, a Button, a menu row or a field", () => {
    const offenders = files.flatMap(offendersIn);
    expect(offenders).toEqual([]);
  });
});

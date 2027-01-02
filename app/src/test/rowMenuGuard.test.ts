// @vitest-environment node
/**
 * One row menu in every saved-item list (#7908, docs/design-system.md ▸
 * "Row menu and keys"). Each list's rows build their right-click menu and
 * their "…" menu with the shared `RowMenu`, from one item list, and the list's
 * keys come from `useFlatRovingNav` with its row actions: F2 renames (where a
 * row has a name to rename) and Delete deletes. A row that hand-rolls its own
 * ContextMenuRoot or DropdownMenuRoot again fails here.
 *
 * The connection tree, the agent trees and Favorites (#7966) take the same
 * menu through `TreeRowMenu`, and F2 on their rows renames in place. So do
 * the Automations list's folder rows (#8022), and the sidebar lists on the
 * shared list row `TreeListRow` (#8114, #8147): Schedules, Workspaces,
 * Services, HTTP monitors, Recent sessions and Plugins.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string) => readFileSync(`${SRC}${path}`, "utf8");

/** Each list's row component. */
const ROW_FILES = [
  // #7967: the automation history.
  "components/AutomationSidebar/HistoryRunRow.tsx",
  "components/AutomationSidebar/HistoryGapRow.tsx",
  // #9687: a network tool's run history.
  "components/NetworkTools/NetworkToolHistoryRow.tsx",
  // #9688, #9758: both Settings ▸ Passwords lists share one row.
  "components/Settings/CredentialListRow.tsx",
  // #9688: its rows and the shared menu live in the list's own file.
  "components/Sidebar/FileBookmarksDialog.tsx",
];

/** The lists on the shared Settings ▸ Passwords row; their menu items live in them. */
const CREDENTIAL_LISTS = [
  "components/Settings/SharedCredentialsSettings.tsx",
  "components/Settings/SavedConnectionSecretsSettings.tsx",
];

/** Each list and the row keys it handles: F2 only where a row can be renamed. */
const LISTS: { file: string; keys: ("onRename" | "onDelete")[] }[] = [
  { file: "components/Schedules/SchedulesSection.tsx", keys: ["onRename", "onDelete"] },
  { file: "components/AutomationSidebar/AutomationSidebar.tsx", keys: ["onRename", "onDelete"] },
  { file: "components/WorkspaceSidebar/WorkspaceSidebar.tsx", keys: ["onRename", "onDelete"] },
  // A history entry has no name of its own to change: Delete removes it.
  { file: "components/RecentSessionsSidebar/RecentSessionsSidebar.tsx", keys: ["onDelete"] },
  // A service row answers Delete with its own run keys (localKeys "serviceRow").
  { file: "components/ServicesSidebar/ServicesSidebar.tsx", keys: ["onRename"] },
  { file: "components/NetworkTools/MonitorsSection.tsx", keys: ["onRename", "onDelete"] },
  // #9686: the Wake-on-LAN panel's saved devices.
  { file: "components/NetworkTools/WolDeviceList.tsx", keys: ["onRename", "onDelete"] },
  // A plugin's name is its manifest's: Delete uninstalls (#7967).
  { file: "components/Plugins/PluginManagerView.tsx", keys: ["onDelete"] },
  // A run has no name of its own: Delete removes it from the history (#7967).
  { file: "components/AutomationSidebar/HistorySection.tsx", keys: ["onDelete"] },
  // A network tool run has no name of its own either: Delete removes it (#9687).
  { file: "components/NetworkTools/NetworkToolHistory.tsx", keys: ["onDelete"] },
  // #9688: shared credentials and file-browser bookmarks rename in place too.
  { file: "components/Settings/SharedCredentialsSettings.tsx", keys: ["onRename", "onDelete"] },
  { file: "components/Sidebar/FileBookmarksDialog.tsx", keys: ["onRename", "onDelete"] },
  // #9758: a saved connection password has no name of its own: Delete forgets it.
  { file: "components/Settings/SavedConnectionSecretsSettings.tsx", keys: ["onDelete"] },
  // #10077: the Processes dialog: Delete opens the row's Send signal… confirm.
  { file: "components/StatusBar/ProcessTablePanel.tsx", keys: ["onDelete"] },
];

describe("one row menu in every saved-item list (#7908)", () => {
  it.each(ROW_FILES)("%s builds its menus with the shared RowMenu", (file) => {
    const source = read(file);
    expect(source).toMatch(/<RowMenu\b/);
    expect(source).not.toMatch(/<(ContextMenuRoot|DropdownMenuRoot)\b/);
  });

  /**
   * Where each list's menu items live (an automation's in its own file). A
   * missed schedule time is not a record of its own: it has nothing to delete.
   */
  const ITEM_FILES = ROW_FILES.filter((file) => !file.endsWith("HistoryGapRow.tsx"))
    .flatMap((file) => (file.endsWith("CredentialListRow.tsx") ? CREDENTIAL_LISTS : [file]))
    .map((file) => file.replace("AutomationRow.tsx", "AutomationRowMenu.tsx"));

  // The two Settings ▸ Passwords lists draw their rows with the one shared row (#9758).
  it.each(CREDENTIAL_LISTS)("%s draws its rows with CredentialListRow", (file) => {
    const source = read(file);
    expect(source).toMatch(/<CredentialListRow\b/);
    expect(source).not.toMatch(/<(RowMenu|ContextMenuRoot|DropdownMenuRoot)\b/);
  });

  it.each(ITEM_FILES)("%s says Delete… with the shared item", (file) => {
    expect(read(file)).toMatch(/<DeleteMenuItem\b/);
  });

  it.each(LISTS)("$file handles the row keys through useFlatRovingNav", ({ file, keys }) => {
    const source = read(file);
    const call = source.slice(source.indexOf("useFlatRovingNav<"));
    expect(call.length).toBeLessThan(source.length);
    // The actions object is the hook's last argument, within its call.
    const args = call.slice(0, call.indexOf(");") + 2);
    for (const key of keys) expect(args).toContain(`${key}:`);
  });
});

/** The sidebar lists' rows on the shared list row (#8114). */
const LIST_ROW_FILES = [
  "components/Schedules/ScheduleRow.tsx",
  "components/WorkspaceSidebar/WorkspaceListItem.tsx",
  "components/ServiceListItem/ServiceListItem.tsx",
  "components/NetworkTools/MonitorListRow.tsx",
  // #9686: the Wake-on-LAN panel's saved devices.
  "components/NetworkTools/WolDeviceRow.tsx",
  // #8147: Recent sessions and Plugins.
  "components/RecentSessionsSidebar/RecentSessionItem.tsx",
  "components/Plugins/PluginRow.tsx",
];

describe("one row menu on the shared list row (#8114)", () => {
  it("TreeListRow builds its menus with TreeRowMenu, the shared RowMenu", () => {
    const source = read("components/Sidebar/TreeListRow.tsx");
    expect(source).toMatch(/<TreeRowMenu\b/);
    expect(source).not.toMatch(/<(ContextMenuRoot|DropdownMenuRoot)\b/);
  });

  it.each(LIST_ROW_FILES)("%s builds its menus with TreeListRow", (file) => {
    const source = read(file);
    expect(source).toMatch(/<TreeListRow\b/);
    expect(source).not.toMatch(/<(ContextMenuRoot|DropdownMenuRoot|RowMenu)\b/);
  });

  it.each(LIST_ROW_FILES)("%s says Delete… with the shared item", (file) => {
    expect(read(file)).toMatch(/<DeleteMenuItem\b/);
  });

  it("a remote agent's header is the shared list row, with one item list (#8251)", () => {
    const header = read("components/Sidebar/AgentNode/AgentHeader.tsx");
    expect(header).toMatch(/<TreeListRow\b/);
    expect(header).not.toMatch(/<(ContextMenuRoot|DropdownMenuRoot|RowMenu|TreeRowMenu)\b/);
    const items = read("components/Sidebar/AgentNode/AgentHeaderMenuItems.tsx");
    expect(items).not.toMatch(/<(ContextMenuContent|DropdownMenuContent)\b/);
    expect(items).toMatch(/<EditMenuItem\b/);
    expect(items).toMatch(/<DeleteMenuItem\b/);
  });
});

/** The trees' row components (#7966). */
const TREE_ROW_FILES = [
  "components/Sidebar/AgentNode/AgentConnectionItem.tsx",
  "components/Sidebar/AgentNode/AgentFolderNode.tsx",
  // The Favorites group's row (#7977).
  "components/Sidebar/FavoriteRow.tsx",
  // The Automations list's folders (#8022) and its rows (#8097).
  "components/AutomationSidebar/AutomationFolderRow.tsx",
  "components/AutomationSidebar/AutomationRow.tsx",
];

/** Where the trees' menu items live: each says Rename and Delete… with the shared items. */
const TREE_ITEM_FILES = [
  "components/Sidebar/ConnectionRowMenuItems.tsx",
  "components/Sidebar/FolderRowMenuItems.tsx",
  "components/Sidebar/AgentNode/AgentConnectionItem.tsx",
  "components/AutomationSidebar/AutomationRowMenu.tsx",
];

/** The trees' F2 handlers: each `onRename:` in these files. */
const TREE_KEY_FILES = [
  "components/Sidebar/ConnectionList.tsx",
  "components/Sidebar/AgentNode/AgentConnectionItem.tsx",
  "components/Sidebar/AgentNode/AgentFolderNode.tsx",
  "components/Sidebar/FavoritesGroup.tsx",
];

describe("one row menu in the connection and agent trees (#7966)", () => {
  it("TreeRowMenu is the shared RowMenu", () => {
    expect(read("components/Sidebar/TreeRowMenu.tsx")).toMatch(/<RowMenu\b/);
  });

  it.each(TREE_ROW_FILES)("%s builds its menus with TreeRowMenu", (file) => {
    const source = read(file);
    expect(source).toMatch(/<TreeRowMenu\b/);
    expect(source).not.toMatch(/<(ContextMenuRoot|DropdownMenuRoot)\b/);
  });

  it("the connection tree's rows use TreeRowMenu; only the empty space has a menu of its own", () => {
    const source = read("components/Sidebar/ConnectionList.tsx");
    // A connection row and a folder row.
    expect(source.match(/<TreeRowMenu\b/g)?.length).toBe(2);
    // The tree's empty space ("New connection", "New folder", "Paste").
    expect(source.match(/<ContextMenuRoot\b/g)?.length).toBe(1);
    expect(source).not.toMatch(/<DropdownMenuRoot\b/);
  });

  it.each(TREE_ITEM_FILES)("%s says Rename and Delete… with the shared items", (file) => {
    const source = read(file);
    expect(source).toMatch(/<RenameMenuItem\b/);
    expect(source).toMatch(/<DeleteMenuItem\b/);
  });

  it.each(TREE_KEY_FILES)("%s: F2 renames in place, never opens an editor", (file) => {
    const handlers = read(file).match(/onRename:[^,\n]*/g) ?? [];
    expect(handlers.length).toBeGreaterThan(0);
    for (const handler of handlers) expect(handler).not.toMatch(/edit/i);
  });

  it.each([
    "components/Sidebar/ConnectionList.tsx",
    "components/Sidebar/AgentNode/AgentConnectionItem.tsx",
    "components/Sidebar/FavoritesGroup.tsx",
  ])("%s renames a connection with useInlineRename", (file) => {
    expect(read(file)).toMatch(/\buseInlineRename\(/);
  });
});

/** Every row you connect to: a saved connection, a favorite, an agent's connection, a recent session. */
const CONNECT_ROW_FILES = [
  "components/Sidebar/ConnectionRowMenuItems.tsx",
  "components/Sidebar/FavoriteRow.tsx",
  "components/Sidebar/AgentNode/AgentConnectionItem.tsx",
  "components/RecentSessionsSidebar/RecentSessionItem.tsx",
];

describe("one set of connect entries in every row you connect to (#8201)", () => {
  it.each(CONNECT_ROW_FILES)("%s takes its connect entries from ConnectMenuItems", (file) => {
    const source = read(file);
    expect(source).toMatch(/<ConnectMenuItems\b/);
    expect(source).not.toContain("Connect in new panel");
    expect(source).not.toMatch(/>\s*Connect\s*</);
  });
});

/**
 * Every source file that draws the shared delete row(s), outside the tests.
 * `DeleteMenuItem` / `DeleteMenuItems` are the row menu's last group.
 */
const DELETE_ROW_FILES = (readdirSync(SRC, { recursive: true }) as string[])
  .map((path) => path.split("\\").join("/"))
  .filter((path) => path.endsWith(".tsx") && !/\.test\.tsx$/.test(path))
  .filter((path) => /<DeleteMenuItems?\b/.test(read(path)));

describe("Delete is a row menu's last item (#9714)", () => {
  it("finds the files that draw the delete rows", () => {
    expect(DELETE_ROW_FILES).toContain("components/Sidebar/FileBrowser.tsx");
    expect(DELETE_ROW_FILES.length).toBeGreaterThan(10);
  });

  // docs/design-system.md ▸ "Row menu and keys" and RowMenuItems.tsx: Delete…
  // is always the menu's last item. The transfer pane once put New folder
  // after it through the shared file menu's `trailing` rows (#9714).
  it.each(DELETE_ROW_FILES)("%s puts nothing after the delete rows", (file) => {
    const source = read(file);
    for (const match of source.matchAll(/<DeleteMenuItems?\b/g)) {
      const end = source.indexOf("/>", match.index);
      const next = source.slice(end + 2).trimStart();
      expect(next.startsWith("</"), `${file}: ${next.slice(0, 40)}`).toBe(true);
    }
  });
});

/**
 * The tab menu, the terminal menu built from the same list and the tab-group
 * chip menu end with their close rows (#9752), as a row menu ends with Delete
 * (#9714). "Reopen closed tab" is the close group's first row, never after
 * "Close all", where a slip of one row would close every tab.
 */
describe("close rows end the tab menu (#9752)", () => {
  /** The source of `export function <name>` up to the next top-level function. */
  const fnBody = (file: string, name: string) => {
    const source = read(file);
    const start = source.indexOf(`export function ${name}(`);
    expect(start, `${file} defines ${name}`).toBeGreaterThanOrEqual(0);
    const next = source.slice(start + 1).search(/\n(export )?function /);
    return next < 0 ? source.slice(start) : source.slice(start, start + 1 + next);
  };

  it("TabManagementClose draws Reopen first and Close all last", () => {
    const body = fnBody("components/Terminal/TabManagementMenu.tsx", "TabManagementClose");
    const ids = [...body.matchAll(/data-testid="(tab-context-[\w-]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual([
      "tab-context-reopen-closed",
      "tab-context-close",
      "tab-context-close-others",
      "tab-context-close-right",
      "tab-context-close-all",
    ]);
  });

  it.each([
    ["components/Terminal/terminalTabMenuItems.tsx", "terminalTabMenuItems", 'key: "close"'],
    [
      "components/Terminal/TabGroupChips.tsx",
      "tabGroupChipMenuItems",
      'testId: "tab-group-ctx-close-others"',
    ],
  ])("%s pushes nothing after its close rows", (file, name, closeRows) => {
    const body = fnBody(file, name);
    const at = body.lastIndexOf(closeRows);
    expect(at, `${name} draws ${closeRows}`).toBeGreaterThanOrEqual(0);
    const rest = body.slice(at);
    // The close rows' own push ends; then only the list's return.
    expect(rest.slice(rest.indexOf("});") + 3)).not.toMatch(/entries\.(push|unshift)\(/);
  });
});

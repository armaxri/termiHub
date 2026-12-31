import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative, sep } from "path";
import { fileURLToPath } from "url";

/**
 * One folder tree (#7907, design-system Rule 7: same look, one
 * implementation). Every foldered list renders its folders through the shared
 * pieces, and nothing in the sidebars draws or wires folders its own way:
 *
 * - the tree's rows, search and counts: `utils/folderTree.ts`;
 * - the folder row: `TreeFolderRow`, its drag wiring `useFolderRowDnd`, its menu
 *   `FolderRowMenuItems`, the inline name `InlineFolderInput` + `useFolderRename`;
 * - the folder keys: `handleFolderTreeKey`;
 * - the empty folder: `EmptyFolderHint`; Collapse/Expand all and Sort: `FolderTreeMenu.tsx`
 *   (`folderTreeMenuEntries` in a toolbar's "…", `FolderTreeMenuItems` in an agent's);
 * - "Move to folder ▸": `MoveToFolderSubmenu`; the delete details: `folderDeleteDetails`.
 *
 * A new foldered list joins {@link FOLDERED_LISTS}.
 */

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(SRC_DIR, path), "utf8");

/**
 * The list-agnostic folder halves Services and Monitors both build on (#9935):
 * the rows, the folder hook and the folder row. A list that draws them joins
 * {@link SHARED_LIST_USERS}.
 */
const SHARED_LIST_FILES = [
  "utils/folderedListRows.ts",
  "components/Sidebar/useListFolders.ts",
  "components/Sidebar/ListFolderNode.tsx",
];

/** The lists built on {@link SHARED_LIST_FILES}, and where each wires them. */
const SHARED_LIST_USERS: { name: string; rows: string; hook: string; node: string }[] = [
  {
    name: "Services",
    rows: "utils/serviceRows.ts",
    hook: "components/ServicesSidebar/useServiceFolders.ts",
    node: "components/ServicesSidebar/ServiceFolderNode.tsx",
  },
  {
    name: "Monitors",
    rows: "components/NetworkTools/monitorFolders.ts",
    hook: "components/NetworkTools/monitorFolders.ts",
    node: "components/NetworkTools/MonitorFolderNode.tsx",
  },
];

/** Each foldered list and the files that render it. */
const FOLDERED_LISTS: { name: string; files: string[] }[] = [
  { name: "Connections", files: ["components/Sidebar/ConnectionList.tsx"] },
  {
    name: "Automations",
    files: [
      "components/AutomationSidebar/AutomationSidebar.tsx",
      "components/AutomationSidebar/AutomationFolderRow.tsx",
      "components/AutomationSidebar/AutomationFolderNode.tsx",
      "components/Sidebar/FolderTreeRoot.tsx",
      "components/AutomationSidebar/useAutomationFolderDelete.ts",
      "components/AutomationSidebar/useAutomationTree.ts",
    ],
  },
  {
    name: "Services",
    files: [
      "components/ServicesSidebar/ServicesSidebar.tsx",
      "components/ServicesSidebar/servicesToolbarMenus.tsx",
      "components/ServicesSidebar/useServiceFolderUi.ts",
      "components/ServicesSidebar/ServiceFolderNode.tsx",
      "components/ServicesSidebar/useServiceFolders.ts",
      "utils/serviceRows.ts",
      // The list-agnostic halves Services shares with Monitors (#9935).
      ...SHARED_LIST_FILES,
    ],
  },
  {
    name: "Monitors",
    files: [
      "components/NetworkTools/MonitorsSection.tsx",
      "components/NetworkTools/NetworkToolsSidebar.tsx",
      "components/NetworkTools/MonitorFolderNode.tsx",
      "components/NetworkTools/useMonitorFolderUi.ts",
      "components/NetworkTools/monitorFolders.ts",
      ...SHARED_LIST_FILES,
    ],
  },
  {
    name: "Workspaces",
    files: [
      "components/WorkspaceSidebar/WorkspaceSidebar.tsx",
      "components/WorkspaceSidebar/WorkspaceFolderNode.tsx",
      "components/WorkspaceSidebar/WorkspaceListItem.tsx",
      "components/WorkspaceSidebar/useWorkspaceTree.ts",
    ],
  },
  {
    name: "Agent connections",
    files: [
      "components/Sidebar/AgentNode/AgentFolderNode.tsx",
      "components/Sidebar/AgentNode/AgentNodeTree.tsx",
      "components/Sidebar/AgentNode/useAgentTree.ts",
      "components/Sidebar/AgentNode/AgentHeaderMenuItems.tsx",
    ],
  },
];

/** The shared pieces every foldered list uses. */
const SHARED_PIECES = [
  "TreeFolderRow",
  "useFolderRowDnd",
  "FolderRowMenuItems",
  "InlineFolderInput",
  "useFolderRename",
  "handleFolderTreeKey",
  "EmptyFolderHint",
  '/FolderTreeMenu"',
  "folderDeleteDetails",
];

/** Words only the shared folder pieces say. */
const SHARED_WORDS: { text: RegExp; owner: string }[] = [
  { text: /New subfolder/, owner: "components/Sidebar/FolderRowMenuItems.tsx" },
  { text: /Delete folder\b/, owner: "components/Sidebar/FolderRowMenuItems.tsx" },
  {
    text: /"Move to folder"|> Move to folder/,
    owner: "components/Sidebar/MoveToFolderSubmenu.tsx",
  },
  { text: /Collapse all folders/, owner: "components/Sidebar/FolderTreeMenu.tsx" },
];

const SIDEBAR_DIRS = [
  "components/Sidebar",
  "components/AutomationSidebar",
  "components/ServicesSidebar",
  "components/WorkspaceSidebar",
  "components/NetworkTools",
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(SRC_DIR, dir))) {
    const path = join(dir, name);
    if (statSync(join(SRC_DIR, path)).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

describe("one folder tree (#7907)", () => {
  for (const list of FOLDERED_LISTS) {
    it(`${list.name} renders its folders through the shared pieces`, () => {
      const source = list.files.map(read).join("\n");
      const missing = SHARED_PIECES.filter((piece) => !source.includes(piece));
      expect(missing).toEqual([]);
    });
  }

  it("Automations builds its tree with the shared tree helpers", () => {
    const source = read("components/AutomationSidebar/useAutomationTree.ts");
    for (const helper of ["flattenFolderTree", "filterFolderTree", "withoutHiddenFolders"]) {
      expect(source).toContain(helper);
    }
  });

  it("the shared list rows build their trees with the shared tree helpers (#9278, #9935)", () => {
    const source = read("utils/folderedListRows.ts");
    for (const helper of ["flattenFolderTree", "filterFolderTree", "withoutHiddenFolders"]) {
      expect(source).toContain(helper);
    }
  });

  for (const list of SHARED_LIST_USERS) {
    it(`${list.name} builds its rows, folders and folder rows with the shared list halves (#9935)`, () => {
      expect(read(list.rows)).toContain("folderedListRows(");
      expect(read(list.hook)).toContain("useListFolders");
      expect(read(list.node)).toContain("<ListFolderNode");
      // No folder row, drag or tree walk of its own beside the shared ones.
      for (const own of [list.rows, list.hook, list.node]) {
        const text = read(own);
        for (const piece of ["<TreeFolderRow", "useFolderRowDnd(", "flattenFolderTree("]) {
          expect(text, `${own} uses ${piece}`).not.toContain(piece);
        }
      }
    });
  }

  it("Workspaces builds its tree with the shared tree helpers (#9419)", () => {
    const source = read("components/WorkspaceSidebar/useWorkspaceTree.ts");
    for (const helper of ["flattenFolderTree", "filterFolderTree", "withoutHiddenFolders"]) {
      expect(source).toContain(helper);
    }
  });

  it("every foldered list's row offers the shared Move to folder submenu (#9419)", () => {
    for (const row of [
      "components/AutomationSidebar/AutomationRowMenu.tsx",
      "components/WorkspaceSidebar/WorkspaceListItem.tsx",
      "components/NetworkTools/MonitorListRow.tsx",
    ]) {
      expect(read(row)).toContain("<MoveToFolderSubmenu");
    }
  });

  it("the lists' own drop space is the one FolderTreeRoot (#9419)", () => {
    for (const list of [
      "components/AutomationSidebar/AutomationSidebar.tsx",
      "components/WorkspaceSidebar/WorkspaceSidebar.tsx",
    ]) {
      expect(read(list)).toContain("<FolderTreeRoot");
    }
  });

  it("every foldered list's store goes through the one folder store half (#9278)", () => {
    for (const slice of [
      "automationFolders.ts",
      "tunnelSlice.ts",
      "embedded-serversSlice.ts",
      "workspacesSlice.ts",
      "httpMonitorsSlice.ts",
    ]) {
      expect(read(`store/slices/${slice}`)).toMatch(/folderListActions</);
    }
  });

  it("an agent folder's rename, keys and drag are the shared ones, not its own (#7986)", () => {
    const folderNode = read("components/Sidebar/AgentNode/AgentFolderNode.tsx");
    // No hand-rolled rename state machine, no droppable of its own.
    expect(folderNode).not.toMatch(/useState\(false\);\s*\/\/ Mirrors/);
    expect(folderNode).not.toContain("renamingRef");
    expect(folderNode).not.toContain("useDroppable");
    const tree = read("components/Sidebar/AgentNode/useAgentTree.ts");
    expect(tree).not.toMatch(/case "ArrowRight"|case "ArrowLeft"/);
  });

  it("the connection tree's rows and search are the shared tree's", () => {
    expect(read("utils/computeVisibleTreeNodes.ts")).toContain("flattenFolderTree");
    expect(read("utils/connectionSearch.ts")).toContain("filterFolderTree");
  });

  it("only the shared pieces say the folder menu's words", () => {
    const offenders: string[] = [];
    for (const dir of SIDEBAR_DIRS) {
      for (const file of sourceFiles(dir)) {
        const path = relative(".", file).split(sep).join("/");
        const text = read(file);
        for (const { text: pattern, owner } of SHARED_WORDS) {
          if (path !== owner && pattern.test(text)) offenders.push(`${path}: ${pattern}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

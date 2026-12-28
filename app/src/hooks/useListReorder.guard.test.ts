import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative, sep } from "path";
import { fileURLToPath } from "url";

/**
 * One reorder implementation (#7906, design-system Rule 7: same look, one
 * implementation). Every sidebar list with a user order reorders through the
 * shared pieces (`hooks/useListReorder.ts`, `components/ui/ReorderList.tsx`),
 * and nothing in the sidebars draws or wires its own:
 *
 * - each reorderable list uses `useReorderRow` for its rows and the shared
 *   moves (`useListMoves`, or the tree's `dropReorderMove` /
 *   `neighbourReorderMove`), never its own index arithmetic;
 * - no sidebar uses dnd-kit's `useSortable` (the second mechanism the agents
 *   had) — the sortable strategies stay in the tab strip and editors;
 * - the drop line, the dragged row's dimming and the drag preview are styled
 *   only in `ui/row.css` (`.ui-row--reorder-over`, `.ui-row--dragging`,
 *   `.ui-drag-preview`);
 * - so is the move-into look (#7993): a folder row or breadcrumb a drag
 *   would land in (`.ui-row--drop-over`) or refuses (`.ui-row--drop-refused`),
 *   and a whole list or pane a drag would land in (`.ui-row-list--drop-over`).
 *   File, connection and automation drags look the same.
 *
 * A new list with a user order joins {@link REORDERABLE_LISTS}.
 */

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(SRC_DIR, path), "utf8");

/** Each reorderable list: the file of its rows and the file of the list. */
const REORDERABLE_LISTS: { name: string; row: string; list: string }[] = [
  {
    name: "Connections",
    row: "components/Sidebar/ConnectionList.tsx",
    list: "components/Sidebar/ConnectionList.tsx",
  },
  {
    name: "Remote agents",
    row: "components/Sidebar/AgentNode.tsx",
    list: "components/Sidebar/ConnectionList.tsx",
  },
  {
    name: "Automations",
    row: "components/AutomationSidebar/AutomationRow.tsx",
    list: "components/AutomationSidebar/AutomationSidebar.tsx",
  },
  {
    name: "Workspaces",
    row: "components/WorkspaceSidebar/WorkspaceListItem.tsx",
    list: "components/WorkspaceSidebar/WorkspaceSidebar.tsx",
  },
  {
    name: "Schedules",
    row: "components/Schedules/ScheduleRow.tsx",
    list: "components/Schedules/SchedulesSection.tsx",
  },
  {
    name: "Network monitors",
    row: "components/NetworkTools/MonitorListRow.tsx",
    list: "components/NetworkTools/MonitorsSection.tsx",
  },
  {
    name: "Wake-on-LAN devices",
    row: "components/NetworkTools/WolDeviceRow.tsx",
    list: "components/NetworkTools/WolDeviceList.tsx",
  },
  {
    name: "Favorites",
    row: "components/Sidebar/FavoriteRow.tsx",
    list: "components/Sidebar/FavoritesGroup.tsx",
  },
  {
    name: "Services",
    row: "components/ServicesSidebar/ServiceReorderRow.tsx",
    list: "components/ServicesSidebar/ServicesSidebar.tsx",
  },
];

/**
 * The areas whose drags draw the shared look (#7993): no CSS file here draws
 * its own drop target, dragged row or drag preview.
 */
const DRAG_LOOK_DIRS = [
  "components/FileList",
  "components/Sidebar",
  "components/TransferView",
  "components/AutomationSidebar",
  "components/WorkspaceSidebar",
  "components/Schedules",
];

/** A selector drawing a drag look of its own: drop target, dragged row, preview. */
const OWN_DRAG_LOOK =
  /\.[\w-]+(--drop-(over|refused|valid|invalid|target)|root-drop|--dragging|__drag-chip|__drag-preview)\b/;

/** The sidebar areas: no `useSortable` there. */
const SIDEBAR_DIRS = [
  "components/Sidebar",
  "components/AutomationSidebar",
  "components/WorkspaceSidebar",
  "components/Schedules",
  "components/NetworkTools",
  "components/ServicesSidebar",
  "components/RecentSessionsSidebar",
  "components/Plugins",
];

function productionSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...productionSources(full));
    else if (/\.(tsx?|css)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

const rel = (full: string) => relative(SRC_DIR, full).split(sep).join("/");

describe("one reorder implementation (#7906)", () => {
  it.each(REORDERABLE_LISTS)("$name rows use the shared reorder row", ({ row }) => {
    const source = read(row);
    expect(source).toMatch(/from "@\/hooks\/useListReorder"/);
    expect(source).toMatch(/\buseReorderRow\(/);
  });

  // The foldered lists are trees (#7907): they move among a folder's rows.
  const TREES = [
    "components/Sidebar/ConnectionList.tsx",
    "components/AutomationSidebar/AutomationSidebar.tsx",
    "components/ServicesSidebar/ServicesSidebar.tsx",
    "components/WorkspaceSidebar/WorkspaceSidebar.tsx",
  ];

  it.each(REORDERABLE_LISTS.filter((l) => !TREES.includes(l.list)))(
    "$name list moves through the shared list pieces",
    ({ list }) => {
      const source = read(list);
      expect(source).toMatch(/\buseListMoves\(/);
      expect(source).toMatch(/<ReorderList\b/);
      expect(source).toMatch(/onMove:/);
    }
  );

  it("the connection tree computes its moves with the shared helpers", () => {
    const tree = read("components/Sidebar/ConnectionList.tsx");
    expect(tree).toMatch(/\bdropReorderMove\(/);
    expect(read("utils/connectionDropTarget.ts")).toMatch(/\bdropReorderMove\(/);
    expect(read("utils/connectionKeyboardMove.ts")).toMatch(/\bneighbourReorderMove\(/);
  });

  it("the automation tree moves through the shared helpers and ReorderList (#7907)", () => {
    expect(read("components/AutomationSidebar/useAutomationTree.ts")).toMatch(
      /\bneighbourReorderMove\(/
    );
    const list = read("components/AutomationSidebar/AutomationSidebar.tsx");
    expect(list).toMatch(/<ReorderList\b/);
    expect(list).toMatch(/onMove:/);
  });

  it("the services tree moves through the shared helpers and ReorderList (#9278)", () => {
    const tree = read("components/ServicesSidebar/useServiceTree.ts");
    expect(tree).toMatch(/\bneighbourReorderMove\(/);
    expect(tree).toMatch(/\bdropReorderMove\(/);
    const list = read("components/ServicesSidebar/ServicesSidebar.tsx");
    expect(list).toMatch(/<ReorderList\b/);
    expect(list).toMatch(/onMove:/);
    for (const slice of ["store/slices/tunnelSlice.ts", "store/slices/embedded-serversSlice.ts"]) {
      expect(read(slice)).toMatch(/\breorderAndPersist\(/);
    }
  });

  it("the workspace tree moves through the shared helpers and ReorderList (#9419)", () => {
    expect(read("components/WorkspaceSidebar/useWorkspaceTree.ts")).toMatch(
      /\bneighbourReorderMove\(/
    );
    const list = read("components/WorkspaceSidebar/WorkspaceSidebar.tsx");
    expect(list).toMatch(/<ReorderList\b/);
    expect(list).toMatch(/onMove:/);
    expect(read("store/slices/workspacesSlice.ts")).toMatch(/\breorderAndPersist\(/);
  });

  it("no sidebar uses dnd-kit's useSortable", () => {
    const offenders = SIDEBAR_DIRS.flatMap((dir) => productionSources(join(SRC_DIR, dir)))
      .filter((file) => /\buseSortable\b/.test(readFileSync(file, "utf8")))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("only ui/row.css styles the reorder look", () => {
    const offenders = productionSources(SRC_DIR)
      .filter((file) => file.endsWith(".css") && rel(file) !== "components/ui/row.css")
      .filter((file) =>
        /--reorder-over|ui-row--dragging|ui-drag-preview/.test(readFileSync(file, "utf8"))
      )
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("the file list, file browser and connection tree draw no drag look of their own (#7993)", () => {
    const offenders = DRAG_LOOK_DIRS.flatMap((dir) => productionSources(join(SRC_DIR, dir)))
      .filter((file) => file.endsWith(".css"))
      .flatMap((file) =>
        readFileSync(file, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .split("\n")
          .filter((line) => OWN_DRAG_LOOK.test(line))
          .map((line) => `${rel(file)}: ${line.trim()}`)
      );
    expect(offenders).toEqual([]);
  });

  it("only ui/row.css styles the move-into look (#7993)", () => {
    const offenders = productionSources(SRC_DIR)
      .filter((file) => file.endsWith(".css") && rel(file) !== "components/ui/row.css")
      .filter((file) =>
        /ui-row--drop-(over|refused)|ui-row-list--drop-over/.test(readFileSync(file, "utf8"))
      )
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("every move menu is the shared MoveMenuItems", () => {
    const offenders = SIDEBAR_DIRS.flatMap((dir) => productionSources(join(SRC_DIR, dir)))
      .filter((file) => /moveShortcutHint|reorderShortcutHint/.test(readFileSync(file, "utf8")))
      .map(rel);
    expect(offenders).toEqual([]);
  });
});

// @vitest-environment node
/**
 * One row menu in every saved-item list (#7908, docs/design-system.md ▸
 * "Row menu and keys"). Each list's rows build their right-click menu and
 * their "…" menu with the shared `RowMenu`, from one item list, and the list's
 * keys come from `useFlatRovingNav` with its row actions: F2 renames (where a
 * row has a name to rename) and Delete deletes. A row that hand-rolls its own
 * ContextMenuRoot or DropdownMenuRoot again fails here.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string) => readFileSync(`${SRC}${path}`, "utf8");

/** Each list's row component. */
const ROW_FILES = [
  "components/Schedules/ScheduleRow.tsx",
  "components/AutomationSidebar/AutomationRow.tsx",
  "components/WorkspaceSidebar/WorkspaceListItem.tsx",
  "components/RecentSessionsSidebar/RecentSessionItem.tsx",
  "components/ServiceListItem/ServiceListItem.tsx",
  "components/NetworkTools/NetworkToolsSidebar.tsx",
  // #7967: the plugin list and the automation history.
  "components/Plugins/PluginRow.tsx",
  "components/AutomationSidebar/HistoryRunRow.tsx",
  "components/AutomationSidebar/HistoryGapRow.tsx",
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
  { file: "components/NetworkTools/NetworkToolsSidebar.tsx", keys: ["onRename", "onDelete"] },
  // A plugin's name is its manifest's: Delete uninstalls (#7967).
  { file: "components/Plugins/PluginManagerView.tsx", keys: ["onDelete"] },
  // A run has no name of its own: Delete removes it from the history (#7967).
  { file: "components/AutomationSidebar/HistorySection.tsx", keys: ["onDelete"] },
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
  const ITEM_FILES = ROW_FILES.filter((file) => !file.endsWith("HistoryGapRow.tsx")).map((file) =>
    file.replace("AutomationRow.tsx", "AutomationRowMenu.tsx")
  );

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

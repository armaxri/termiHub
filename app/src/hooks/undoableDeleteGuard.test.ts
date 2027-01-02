/**
 * Guard for the one delete flow (#7909, design-system "Sidebars and lists").
 *
 * Every list of saved items deletes through `useUndoableDelete`: one hook, one
 * confirmation component (`ConfirmDeleteDialog`, rendered only by the hook),
 * one Undo toast. Permanent file deletes (File browser, Transfer) are the named
 * exception: they confirm only, through the same dialog, rendered by their one
 * shared flow `useFileDelete` (#8802).
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative, sep } from "path";
import { fileURLToPath } from "url";

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A path below src/ with forward slashes, on Windows too. */
const rel = (full: string) => relative(SRC_DIR, full).split(sep).join("/");

/** The folders of the sidebar lists of saved items. */
const LIST_DIRS = [
  "components/Sidebar",
  "components/AutomationSidebar",
  "components/Schedules",
  "components/WorkspaceSidebar",
  "components/ServicesSidebar",
  "components/NetworkTools",
  "components/RecentSessionsSidebar",
];

/**
 * Files in those folders that may render a delete confirmation of their own:
 * the confirm-only remote file delete, and the agent's Stop and delete confirm
 * (#7124), whose Delete then goes through the hook with Undo (#10132).
 */
const EXEMPT = new Set([
  "components/Sidebar/FileBrowser.tsx",
  "components/Sidebar/ConfirmAgentDeleteDialog.tsx",
]);

/** Each list and the file whose delete goes through the hook. */
const LISTS: Record<string, string> = {
  connections: "components/Sidebar/ConnectionList.tsx",
  "agent connections": "components/Sidebar/AgentNode/useAgentItemDelete.ts",
  "remote agents": "components/Sidebar/AgentNode/useAgentDelete.tsx",
  automations: "components/AutomationSidebar/AutomationSidebar.tsx",
  schedules: "components/Schedules/SchedulesSection.tsx",
  workspaces: "components/WorkspaceSidebar/WorkspaceSidebar.tsx",
  tunnels: "hooks/useTunnelDeleteConfirm.ts",
  "file servers": "components/ServicesSidebar/useFileServerActions.ts",
  monitors: "components/NetworkTools/monitorDelete.ts",
  "wake-on-lan devices": "components/NetworkTools/WolDeviceList.tsx",
  "recent sessions": "components/RecentSessionsSidebar/RecentSessionsSidebar.tsx",
  "network tool history": "components/NetworkTools/NetworkToolHistory.tsx",
  "custom themes": "components/Settings/AppearanceSettings.tsx",
};

function collect(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collect(full));
    else if (/\.tsx?$/.test(entry) && !entry.includes(".test.")) out.push(full);
  }
  return out;
}

function listFiles(): { path: string; source: string }[] {
  return LIST_DIRS.flatMap((dir) => collect(join(SRC_DIR, dir)))
    .map((full) => ({ path: rel(full), source: readFileSync(full, "utf8") }))
    .filter(({ path }) => !EXEMPT.has(path));
}

describe("one delete flow (#7909)", () => {
  it("every saved-item list deletes through useUndoableDelete", () => {
    for (const [list, file] of Object.entries(LISTS)) {
      const source = readFileSync(join(SRC_DIR, file), "utf8");
      expect(source, `${list}: ${file}`).toMatch(/\buseUndoableDelete\b/);
    }
  });

  it.each([
    "components/Sidebar/AgentNode/AgentConnectionItem.tsx",
    "components/Sidebar/AgentNode/AgentFolderNode.tsx",
  ])("the agent tree's %s deletes through useAgentItemDelete (#7966)", (file) => {
    expect(readFileSync(join(SRC_DIR, file), "utf8")).toMatch(/\buseAgentItemDelete\(/);
  });

  it("no list renders a delete confirmation of its own", () => {
    const offenders = listFiles()
      .filter(
        ({ source }) =>
          /\bConfirmDeleteDialog\b/.test(source) ||
          /confirmLabel=["{]+"?Delete/.test(source) ||
          /\buseUndoableDeleteOptOut\b/.test(source)
      )
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it("only the hook and the confirm-only file deletes render ConfirmDeleteDialog", () => {
    const users = collect(SRC_DIR)
      .map((full) => ({ path: rel(full), source: readFileSync(full, "utf8") }))
      .filter(({ source }) => /<ConfirmDeleteDialog\b/.test(source))
      .map(({ path }) => path)
      .sort();
    // A shared credential's secret cannot be put back either: its delete
    // always asks, through the same dialog, with no Undo (#9688).
    expect(users).toEqual(
      [
        "components/Settings/SharedCredentialsSettings.tsx",
        "hooks/useFileDelete.tsx",
        "hooks/useUndoableDelete.tsx",
      ].sort()
    );
  });

  it("the custom theme delete has no flow of its own (#7940)", () => {
    const source = readFileSync(
      join(SRC_DIR, "components/Settings/AppearanceSettings.tsx"),
      "utf8"
    );
    expect(source).not.toMatch(/\bConfirmDeleteDialog\b/);
    expect(source).not.toMatch(/\buseUndoableDeleteOptOut\b/);
    expect(source).not.toMatch(/\bshowUndoToast\b/);
  });

  it("Services has no ConfirmDialog other than the lifecycle one", () => {
    const sidebar = readFileSync(
      join(SRC_DIR, "components/ServicesSidebar/ServicesSidebar.tsx"),
      "utf8"
    );
    const dialogs = sidebar.match(/<ConfirmDialog\b[^>]*?testIdBase="([^"]+)"/gs) ?? [];
    expect(sidebar.match(/<ConfirmDialog\b/g)?.length ?? 0).toBe(1);
    expect(dialogs.join("")).toContain("confirm-service-lifecycle");
  });
});

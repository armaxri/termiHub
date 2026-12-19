/**
 * Guard for the one sidebar header layout (#7904, docs/design-system.md,
 * "Sidebars and lists" ▸ "Header order").
 *
 * Every sidebar view stacks the same parts in the same order, each from its one
 * shared implementation: `SidebarToolbar` (New… first), then `SidebarSearch`,
 * then the content, whose sections use the one `SidebarSectionHeader` and whose
 * empty search shows the one `SidebarNoResults`. A view that builds its own
 * search, section header or no-results line fails here.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative } from "path";
import { fileURLToPath } from "url";

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Each sidebar view, by file, and which header parts it has. */
const VIEWS: { file: string; toolbar: boolean; search: boolean; sections: boolean }[] = [
  { file: "components/Sidebar/ConnectionList.tsx", toolbar: true, search: true, sections: true },
  {
    file: "components/AutomationSidebar/AutomationSidebar.tsx",
    toolbar: true,
    search: true,
    sections: true,
  },
  {
    file: "components/ServicesSidebar/ServicesSidebar.tsx",
    toolbar: true,
    search: true,
    sections: true,
  },
  {
    file: "components/RecentSessionsSidebar/RecentSessionsSidebar.tsx",
    toolbar: true,
    search: true,
    sections: false,
  },
  {
    file: "components/WorkspaceSidebar/WorkspaceSidebar.tsx",
    toolbar: true,
    search: true,
    sections: false,
  },
  {
    file: "components/Plugins/PluginManagerView.tsx",
    toolbar: true,
    search: true,
    sections: true,
  },
  {
    file: "components/NetworkTools/NetworkToolsSidebar.tsx",
    toolbar: true,
    search: true,
    sections: true,
  },
];

/** Source with comments removed, so a mention in a comment does not count. */
function code(file: string): string {
  return readFileSync(join(SRC_DIR, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

function collectTsx(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectTsx(full));
    else if (/\.tsx?$/.test(entry) && !entry.includes(".test.")) out.push(full);
  }
  return out;
}

describe("every sidebar view has the one header layout (#7904)", () => {
  for (const view of VIEWS) {
    describe(view.file, () => {
      const source = code(view.file);
      const at = (tag: string) => source.indexOf(`<${tag}`);

      it("uses the shared parts it needs, and no hand-made ones", () => {
        expect(at("SidebarToolbar") >= 0, "SidebarToolbar").toBe(view.toolbar);
        expect(at("SidebarSearch") >= 0, "SidebarSearch").toBe(view.search);
        expect(at("SidebarSectionHeader") >= 0, "SidebarSectionHeader").toBe(view.sections);
        // A search has the one no-results state.
        expect(at("SidebarNoResults") >= 0, "SidebarNoResults").toBe(view.search);
        expect(at("SearchInput"), "a bare SearchInput").toBe(-1);
        expect(/<h3\b/.test(source), "a hand-made <h3> section title").toBe(false);
      });

      it("stacks toolbar, search and sections in that order", () => {
        const order = ["SidebarToolbar", "SidebarSearch", "SidebarSectionHeader"]
          .map(at)
          .filter((index) => index >= 0);
        expect(order).toEqual([...order].sort((a, b) => a - b));
      });
    });
  }

  it("every view lists something, so every view has the search (#8161)", () => {
    // docs/design-system.md, "Header order": the search is shown whenever the
    // list has items. A view listed here without it is a missing search.
    expect(VIEWS.filter((view) => !view.search).map((view) => view.file)).toEqual([]);
  });

  it("Recent keeps quick connect directly under its toolbar", () => {
    const source = code("components/RecentSessionsSidebar/RecentSessionsSidebar.tsx");
    const toolbar = source.indexOf("<SidebarToolbar");
    const quick = source.indexOf("<QuickConnectBar");
    const search = source.indexOf("<SidebarSearch");
    expect(toolbar).toBeLessThan(quick);
    expect(quick).toBeLessThan(search);
  });

  it("Connections puts New first in its toolbar, above the search", () => {
    const source = code("components/Sidebar/ConnectionList.tsx");
    const toolbar = source.slice(
      source.indexOf("<SidebarToolbar"),
      source.indexOf("<SidebarSearch")
    );
    expect(toolbar.indexOf("connectionsNewAction(")).toBeGreaterThan(-1);
    expect(toolbar.indexOf("connectionsNewAction(")).toBeLessThan(
      toolbar.indexOf("folderTreeMenuEntries(")
    );
  });

  it("there is one section header: the old group header is gone", () => {
    // Spelled in two parts so `git grep` for the old name finds nothing (#7904).
    const old = ["SidebarGroup", "Header"].join("");
    const users = collectTsx(join(SRC_DIR, "components"))
      .filter((file) => readFileSync(file, "utf8").includes(old))
      .map((file) => relative(SRC_DIR, file));
    expect(users).toEqual([]);
  });
});

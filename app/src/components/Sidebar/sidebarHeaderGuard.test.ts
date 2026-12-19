/**
 * Guard for the one sidebar header layout (#7904, docs/design-system.md,
 * "Sidebars and lists" ▸ "Header order").
 *
 * Every sidebar view stacks the same parts in the same order, each from its one
 * shared implementation: `SidebarToolbar` (New… first), then `SidebarSearch`,
 * then the content, whose sections use the one `SidebarSectionHeader`. A search
 * that hides every item shows the one no-results block, which only
 * `SidebarSearch` renders, right under its field (#8175). A view that builds
 * its own search, section header or no-results line fails here.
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
    // One list, no sections (#8162), as Recent and Workspaces.
    file: "components/Plugins/PluginManagerView.tsx",
    toolbar: true,
    search: true,
    sections: false,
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

/**
 * Every opening JSX tag `<name …>` in `source`, props included. Braces are
 * counted so a `>` inside a prop expression does not end the tag.
 */
function jsxElements(source: string, name: string): string[] {
  const tags: string[] = [];
  const open = new RegExp(`<${name}\\b`, "g");
  for (let m = open.exec(source); m; m = open.exec(source)) {
    let depth = 0;
    let end = m.index + m[0].length;
    for (; end < source.length; end++) {
      const ch = source[end];
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      else if (ch === ">" && depth === 0) break;
    }
    tags.push(source.slice(m.index, end + 1));
  }
  return tags;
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
        // A search has the one no-results state, and the search renders it
        // under its field, so no view places its own (#8175).
        expect(at("SidebarNoResults"), "a view's own SidebarNoResults").toBe(-1);
        const search = jsxElements(source, "SidebarSearch")[0] ?? "";
        expect(/\bnothingMatches=\{/.test(search), "SidebarSearch nothingMatches").toBe(
          view.search
        );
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

  it("only the search renders the no-results block (#8175)", () => {
    const users = collectTsx(join(SRC_DIR, "components"))
      .map((file) => relative(SRC_DIR, file))
      .filter((file) => code(file).includes("<SidebarNoResults"));
    expect(users).toEqual(["components/ui/SidebarSearch.tsx"]);
  });

  it("no view adds a hint line under its no-results block (#8175)", () => {
    // One text pattern everywhere: the message and Clear search, nothing more.
    const source = code("components/ui/SidebarNoResults.tsx");
    expect(source).not.toMatch(/\bdescription=/);
  });

  it("every view lists something, so every view has the search (#8161)", () => {
    // docs/design-system.md, "Header order": the search is shown whenever the
    // list has items. A view listed here without it is a missing search.
    expect(VIEWS.filter((view) => !view.search).map((view) => view.file)).toEqual([]);
  });

  it("Recent keeps quick connect inside its toolbar, not over the search (#8179)", () => {
    const source = code("components/RecentSessionsSidebar/RecentSessionsSidebar.tsx");
    const toolbar = source.indexOf("<SidebarToolbar");
    const toolbarEnd = source.indexOf("/>", source.indexOf("menuEntries=", toolbar));
    const quick = source.indexOf("<QuickConnectBar");
    const search = source.indexOf("<SidebarSearch");
    // The field is the toolbar's leading control, so the one search is the
    // only field under the toolbar.
    expect(toolbar).toBeLessThan(quick);
    expect(quick).toBeLessThan(toolbarEnd);
    expect(source.indexOf("<QuickConnectBar", quick + 1)).toBe(-1);
    expect(toolbarEnd).toBeLessThan(search);
    expect(source).toContain('testId: "recent-sessions-quick-connect"');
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

  it("every section header folds: each passes collapse (#8162)", () => {
    // One look and one behaviour: a section title has the one chevron and
    // folds, its open state kept in sidebarSections.ts. A header without
    // `collapse` is the old flat look; a view with one list has no header.
    const offenders: string[] = [];
    for (const file of collectTsx(join(SRC_DIR, "components"))) {
      const source = code(relative(SRC_DIR, file));
      for (const tag of jsxElements(source, "SidebarSectionHeader")) {
        if (!/\bcollapse=\{/.test(tag))
          offenders.push(`${relative(SRC_DIR, file)}: ${tag.slice(0, 60).replace(/\s+/g, " ")}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the sections that may render without collapse always get it in the sidebar", () => {
    // Schedules and History take `collapse` optionally (their header passes
    // it on); every sidebar use must pass it (#8162).
    const offenders: string[] = [];
    for (const file of collectTsx(join(SRC_DIR, "components"))) {
      const source = code(relative(SRC_DIR, file));
      for (const name of ["SchedulesSection", "HistorySection"]) {
        for (const tag of jsxElements(source, name)) {
          if (/\bshowTitle=\{false\}/.test(tag)) continue;
          if (!/\bcollapse=\{/.test(tag)) offenders.push(`${relative(SRC_DIR, file)}: <${name}`);
        }
      }
    }
    expect(offenders).toEqual([]);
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

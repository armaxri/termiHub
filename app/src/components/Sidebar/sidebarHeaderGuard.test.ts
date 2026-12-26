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
const VIEWS: {
  file: string;
  /** The files it renders its section headers from, after its own content. */
  parts?: string[];
  toolbar: boolean;
  search: boolean;
  sections: boolean;
}[] = [
  { file: "components/Sidebar/ConnectionList.tsx", toolbar: true, search: true, sections: true },
  {
    file: "components/AutomationSidebar/AutomationSidebar.tsx",
    toolbar: true,
    search: true,
    sections: true,
  },
  {
    file: "components/ServicesSidebar/ServicesSidebar.tsx",
    parts: ["components/ServicesSidebar/GroupHeader.tsx"],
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

/**
 * The expression of prop `name` in a JSX tag (`name={…}`), braces matched, or
 * `null` when the tag does not pass it.
 */
function propExpression(tag: string, name: string): string | null {
  const m = new RegExp(`\\b${name}=\\{`).exec(tag);
  if (!m) return null;
  let depth = 1;
  let end = m.index + m[0].length;
  for (; end < tag.length && depth > 0; end++) {
    if (tag[end] === "{") depth++;
    else if (tag[end] === "}") depth--;
  }
  return tag.slice(m.index + m[0].length, end - 1);
}

/**
 * The object literal around `at` in an expression: from its unmatched `{`
 * before `at` to the matching `}` after it ("" when there is none).
 */
function enclosingObject(source: string, at: number): string {
  let start = at;
  for (let depth = 0; start >= 0; start--) {
    if (source[start] === "}") depth++;
    else if (source[start] === "{" && depth-- === 0) break;
  }
  if (start < 0) return "";
  let end = at;
  for (let depth = 0; end < source.length; end++) {
    if (source[end] === "{") depth++;
    else if (source[end] === "}" && depth-- === 0) break;
  }
  return source.slice(start, end + 1);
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
      const source = [view.file, ...(view.parts ?? [])].map(code).join("\n");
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
      .filter((file) => code(file).includes("<SidebarNoResults"))
      // Windows paths use backslashes; compare in POSIX form.
      .map((file) => file.split("\\").join("/"))
      .sort();
    // The Log Viewer's search is not a sidebar list, but its no-match state is
    // the same block, so it reads the same (#8574).
    expect(users).toEqual([
      "components/LogViewer/LogViewer.tsx",
      "components/ui/SidebarSearch.tsx",
    ]);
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

  it("no section header shows a destructive or icon-only inline action (#8180)", () => {
    // docs/design-system.md, "Header order": a section header follows the
    // toolbar rules. Its actions are labelled; a destructive one (Clear
    // history…) sits in its one "…" (`menuEntries`, `danger`), never inline at
    // the right edge. The one icon-only control is the section's New plus.
    const offenders: string[] = [];
    for (const file of collectTsx(join(SRC_DIR, "components"))) {
      const name = relative(SRC_DIR, file);
      const source = code(name);
      for (const tag of jsxElements(source, "SidebarSectionHeader")) {
        const actions = propExpression(tag, "actions");
        if (actions === null) continue;
        if (/\bTrash\w*\b|\bdanger\b|variant="danger/.test(actions))
          offenders.push(`${name}: a destructive inline header action`);
        // A responsive action may be icon-only only as the section's New plus
        // (Schedules', #8192); any other folds into the "…" instead.
        for (const m of actions.matchAll(/\biconOnly:\s*true\b/g)) {
          const action = enclosingObject(actions, m.index);
          const isNew = /\bicon:\s*<Plus\b/.test(action) && /\blabel:\s*"New /.test(action);
          if (!isNew) offenders.push(`${name}: an icon-only responsive header action`);
        }
        // Inline controls the actions name by variable are read where they
        // are built, below.
        const buttons = [
          actions,
          ...[...actions.matchAll(/\{(\w+)\}/g)].map((m) => {
            const at = source.search(new RegExp(`const ${m[1]} =`));
            return at < 0 ? "" : source.slice(at, source.indexOf(";", at));
          }),
        ].flatMap((part) => jsxElements(part, "Button"));
        for (const button of buttons) {
          if (!/\biconOnly\b/.test(button) || /\biconOnly=\{false\}/.test(button)) continue;
          const testId = /data-testid="([^"]+)"/.exec(button)?.[1] ?? "";
          const isNew = /icon=\{<Plus\b/.test(button) && /aria-label="New /.test(button);
          if (!isNew)
            offenders.push(`${name}: ${testId || "a button"} is an icon-only inline header action`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("History's clear, Schedules' pause and Monitors' header follow it (#8180, #8192)", () => {
    const history = code("components/AutomationSidebar/HistorySection.tsx");
    const header = jsxElements(history, "SidebarSectionHeader")[0] ?? "";
    expect(propExpression(header, "actions")).toBeNull();
    const menu = propExpression(header, "menuEntries") ?? "";
    expect(menu).toContain('testId: "automation-history-clear"');
    expect(menu).toMatch(/\bdanger: true\b/);
    expect(menu).toContain('t("automationHistory.clear.all")');
    // Schedules' Pause all folds into its "…", never to an icon (#8192).
    const schedules = code("components/Schedules/SchedulesSection.tsx");
    const schedulesHeader = jsxElements(schedules, "SidebarSectionHeader")[0] ?? "";
    expect(propExpression(schedulesHeader, "actions")).toContain(
      'testId: "schedules-pause-toggle"'
    );
    expect(propExpression(schedulesHeader, "menuEntries")).toContain(
      'testId: "schedules-pause-toggle"'
    );
    // The list is live (#986, #6052): no Refresh beside its title.
    for (const file of [
      "components/NetworkTools/NetworkToolsSidebar.tsx",
      "components/NetworkTools/MonitorsSection.tsx",
    ])
      expect(code(file), file).not.toContain("network-refresh-monitors");
  });

  it("the Remote agents headers are the shared list row, not a group header (#8251)", () => {
    expect(code("components/Sidebar/AgentNode/AgentHeader.tsx")).toMatch(/<TreeListRow\b/);
    // The two-line agent header's own markup and styles are gone.
    const old = ["connection-list__group-header", "connection-list__group-row"];
    const users = [
      ...collectTsx(join(SRC_DIR, "components")),
      join(SRC_DIR, "components", "Sidebar", "ConnectionList.css"),
    ]
      .filter((file) => old.some((name) => readFileSync(file, "utf8").includes(name)))
      .map((file) => relative(SRC_DIR, file));
    expect(users).toEqual([]);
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

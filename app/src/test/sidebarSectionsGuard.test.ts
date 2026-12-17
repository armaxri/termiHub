// @vitest-environment node
/**
 * One store for every sidebar section's open state (#7904, #7945,
 * docs/design-system.md ▸ "Sidebars and lists"). Each collapsible section
 * keeps whether it is open in `components/Sidebar/sidebarSections.ts`, so
 * every section remembers its state the same way. A sidebar that keeps a
 * section's open state again in a store or `useState` of its own fails here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const SHARED_STORE = "components/Sidebar/sidebarSections.ts";

/** Every non-test source file under `app/src`, relative to it. */
function sources(dir = SRC): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : sources(path);
    if (!/\.tsx?$/.test(name) || /\.(test|spec)\.tsx?$/.test(name) || name.endsWith(".d.ts"))
      return [];
    return [relative(SRC, path).split("\\").join("/")];
  });
}

const read = (path: string) => readFileSync(join(SRC, path), "utf8");
const ALL = sources();

/** A store field holding whether something is open, collapsed or expanded. */
const OPEN_FIELD =
  /^\s+\w*(Open|Collapsed|Expanded)\??:\s*(boolean|(Readonly<)?Record<string, boolean>>?)\s*;/m;

/**
 * Stores whose open field is not a sidebar section: the diagnostics dialog's
 * export panel.
 */
const NOT_SECTIONS = new Set(["components/Diagnostics/diagnosticsDialogStore.ts"]);

/** A boolean `useState` named for an open, collapsed or expanded state. */
const OPEN_USE_STATE =
  /const \[\s*\w*(open|Open|collapsed|Collapsed|expanded|Expanded)\w*\s*,[^\]]*\]\s*=\s*useState(<boolean>)?\(\s*(true|false)\s*\)/;

describe("one store for every sidebar section's open state (#7945)", () => {
  it("finds the source files", () => {
    expect(ALL).toContain(SHARED_STORE);
    expect(ALL).toContain("components/AutomationSidebar/automationSections.ts");
  });

  it("no zustand store besides sidebarSections.ts keeps an open state", () => {
    const offenders = ALL.filter(
      (file) => file !== SHARED_STORE && !NOT_SECTIONS.has(file) && /\bcreate</.test(read(file))
    ).filter((file) => OPEN_FIELD.test(read(file)));
    expect(offenders).toEqual([]);
  });

  /** The files that render a section header. */
  const HEADER_FILES = ALL.filter((file) => /<SidebarSectionHeader\b/.test(read(file)));

  it("finds the files that render a section header", () => {
    expect(HEADER_FILES).toEqual(
      expect.arrayContaining([
        "components/AutomationSidebar/AutomationSidebar.tsx",
        "components/Sidebar/ConnectionList.tsx",
        "components/ServicesSidebar/ServicesSidebar.tsx",
      ])
    );
  });

  it.each(HEADER_FILES)("%s keeps no section open state in useState", (file) => {
    expect(read(file)).not.toMatch(OPEN_USE_STATE);
  });

  it("the Automations sections read their open state from the shared store", () => {
    const source = read("components/AutomationSidebar/automationSections.ts");
    expect(source).toMatch(/from "@\/components\/Sidebar\/sidebarSections"/);
    expect(source).toContain('"automations.list"');
    expect(source).toContain('"automations.history"');
    expect(source).toContain('"automations.schedules"');
  });
});

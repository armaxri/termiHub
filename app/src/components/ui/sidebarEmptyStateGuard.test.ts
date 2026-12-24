/**
 * Guard for the one sidebar zero-state pattern (#6579).
 *
 * Every sidebar area's first-use empty renders `SidebarEmptyState`, and every
 * use passes an icon and a "No <things> yet" title without a final period. A
 * title passed through the catalog (`t("key")`) is resolved against it.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative } from "path";
import { fileURLToPath } from "url";
import { t, type MessageId } from "@/i18n/catalog";

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The first-use empty of each sidebar area, by file. */
const SIDEBAR_AREAS = [
  "components/Sidebar/ConnectionsEmptyState.tsx",
  "components/Plugins/PluginManagerView.tsx",
  "components/AutomationSidebar/AutomationSidebar.tsx",
  "components/Schedules/SchedulesSection.tsx",
  "components/ServicesSidebar/ServicesSidebar.tsx",
  "components/WorkspaceSidebar/WorkspacesEmptyState.tsx",
  "components/Sidebar/ConnectionList.tsx",
  // The Monitors section of the Network tools sidebar.
  "components/NetworkTools/MonitorsSection.tsx",
  "components/RecentSessionsSidebar/RecentSessionsSidebar.tsx",
  // The File browser while no tab is open (#8539).
  "components/Sidebar/FileBrowser.tsx",
];

function collectTsx(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectTsx(full));
    else if (entry.endsWith(".tsx") && !entry.includes(".test.")) out.push(full);
  }
  return out;
}

/** Each `<SidebarEmptyState …/>` element's props source in a file. */
function usages(source: string): string[] {
  const found: string[] = [];
  let at = source.indexOf("<SidebarEmptyState");
  while (at >= 0) {
    // The element ends at the first "/>" at JSX nesting depth 0 of braces.
    let depth = 0;
    let end = at;
    for (let i = at; i < source.length; i++) {
      const c = source[i];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (depth === 0 && c === "/" && source[i + 1] === ">") {
        end = i;
        break;
      }
    }
    found.push(source.slice(at, end));
    at = source.indexOf("<SidebarEmptyState", end);
  }
  return found;
}

/** The literal title of one usage, resolving a `t("key")` title. */
function titleOf(props: string): string | null {
  const literal = /\btitle="([^"]*)"/.exec(props);
  if (literal) return literal[1];
  const keyed = /\btitle=\{t\("([^"]+)"\)\}/.exec(props);
  if (keyed) return t(keyed[1] as MessageId);
  return null;
}

describe("sidebar first-use empties share one pattern (#6579)", () => {
  it("each sidebar area renders SidebarEmptyState", () => {
    for (const file of SIDEBAR_AREAS) {
      const source = readFileSync(join(SRC_DIR, file), "utf8");
      expect(usages(source).length, file).toBeGreaterThan(0);
    }
  });

  it("every SidebarEmptyState passes an icon and a 'No … yet' title without a final period", () => {
    const problems: string[] = [];
    for (const file of collectTsx(join(SRC_DIR, "components"))) {
      const source = readFileSync(file, "utf8");
      for (const props of usages(source)) {
        const where = relative(SRC_DIR, file);
        if (!/\bicon=\{/.test(props)) problems.push(`${where}: no icon`);
        const title = titleOf(props);
        if (title === null) problems.push(`${where}: title is not a literal or t("key")`);
        else if (!/^No .+ yet$/.test(title)) problems.push(`${where}: title "${title}"`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("finds titles through the catalog", () => {
    expect(titleOf('title={t("automation.empty.title")}')).toBe("No automations yet");
    expect(titleOf('title="No monitors yet."')).toBe("No monitors yet.");
  });
});

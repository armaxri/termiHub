// @vitest-environment node
/**
 * One Stop icon (#8163). Stopping a running thing (a session, a service, a
 * monitor, a network tool's run, a recording, an automation) shows the shared
 * solid `StopIcon` in every row, menu and panel. Services drew a filled
 * square while monitors and the network tools drew a stop circle. A state
 * that is not an action (a tab that exited, a run that was cancelled) keeps
 * its own icon; those files are listed here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../..", import.meta.url));

/** States, not actions: they may draw a stop circle. */
const STATE_ICONS = new Set([
  path.join("components", "Terminal", "tabStatusIcons.ts"),
  path.join("components", "AutomationSidebar", "HistoryRunRow.tsx"),
]);
/** The icon itself, and the menu's unticked checkbox. */
const SQUARE_USERS = new Set([
  path.join("components", "ui", "StopIcon.tsx"),
  path.join("components", "ui", "Menu.tsx"),
]);

function productionSources(dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules") continue;
      out.push(...productionSources(full));
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(path.relative(SRC, full));
    }
  }
  return out;
}

/** The names a file imports from lucide-react. */
function lucideNames(text: string): string[] {
  const found = text.match(/import\s*\{([^}]*)\}\s*from\s*"lucide-react"/);
  return found ? found[1].split(",").map((name) => name.trim()) : [];
}

const FILES = productionSources().map((file) => ({
  file,
  names: lucideNames(readFileSync(path.join(SRC, file), "utf8")),
}));

describe("one Stop icon (#8163)", () => {
  it("reads the lucide imports", () => {
    expect(FILES.find(({ file }) => SQUARE_USERS.has(file))?.names).toContain("Square");
  });

  it("draws no stop circle for an action", () => {
    const circles = FILES.filter(
      ({ file, names }) =>
        !STATE_ICONS.has(file) && names.some((name) => /^(StopCircle|CircleStop)$/.test(name))
    ).map(({ file }) => file);
    expect(circles).toEqual([]);
  });

  it("draws Stop through StopIcon, never its own square", () => {
    const squares = FILES.filter(
      ({ file, names }) => !SQUARE_USERS.has(file) && names.includes("Square")
    ).map(({ file }) => file);
    expect(squares).toEqual([]);
  });
});

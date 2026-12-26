// @vitest-environment node
/**
 * One Stop icon (#8163). Stopping a running thing (a session, a service, a
 * monitor, a network tool's run, a recording, an automation) shows the shared
 * small solid `StopIcon` in every row, menu and panel. Services drew a filled
 * square while monitors and the network tools drew a stop circle. A tab whose
 * process exited by itself is no stop and keeps its own icon; that file is
 * listed here. A stopped run draws `MEANING_ICONS.stop`, this square (#8245).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../..", import.meta.url));

/** A state, not an action: it may draw a stop circle. */
const STATE_ICONS = new Set([path.join("components", "Terminal", "tabStatusIcons.ts")]);
/**
 * The menu's unticked checkbox. `StopIcon` draws its own smaller square, never
 * lucide's, which is the check box's size (#9056).
 */
const SQUARE_USERS = new Set([path.join("components", "ui", "Menu.tsx")]);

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

  it("StopIcon is not lucide's check-box square (#9056)", () => {
    expect(
      FILES.find(({ file }) => file === path.join("components", "ui", "StopIcon.tsx"))?.names
    ).not.toContain("Square");
  });

  it("draws Stop through StopIcon, never its own square", () => {
    const squares = FILES.filter(
      ({ file, names }) => !SQUARE_USERS.has(file) && names.includes("Square")
    ).map(({ file }) => file);
    expect(squares).toEqual([]);
  });
});

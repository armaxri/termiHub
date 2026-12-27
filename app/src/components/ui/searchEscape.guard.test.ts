// @vitest-environment node
/**
 * One Escape rule for every search field (#9684). `SearchInput` clears a query
 * on Escape and lets an empty field's Escape through. A file that renders a
 * search field must not clear its query on Escape itself: SidebarSearch,
 * Settings search and the Log Viewer each carried such a copy, and the other
 * filters had none.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../..", import.meta.url));

function productionSources(dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules") continue;
      out.push(...productionSources(full));
    } else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) {
      out.push(path.relative(SRC, full));
    }
  }
  return out;
}

/** An Escape branch that empties a query: `setX("")` or `onXChange("")`. */
const ESCAPE_CLEARS = /"Escape"[\s\S]{0,300}?(?:set\w*|on\w*Change)\(\s*""\s*\)/;

const SEARCH_FILES = productionSources().filter((file) =>
  /<(SearchInput|SidebarSearch)\b/.test(readFileSync(path.join(SRC, file), "utf8"))
);

describe("one Escape rule for search fields (#9684)", () => {
  it("finds the files that render a search field", () => {
    expect(SEARCH_FILES.length).toBeGreaterThan(10);
  });

  it("leaves clearing on Escape to SearchInput", () => {
    const copies = SEARCH_FILES.filter((file) =>
      ESCAPE_CLEARS.test(readFileSync(path.join(SRC, file), "utf8"))
    );
    expect(copies).toEqual([]);
  });
});

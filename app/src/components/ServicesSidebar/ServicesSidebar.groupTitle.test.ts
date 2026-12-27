/**
 * A group's name keeps its room at the narrowest sidebar (#8420): the counts
 * beside it give way, never the name ("SSH tunne…"), and drop out in whole parts,
 * never cut mid-word ("1 error · 1 wai…", #8501). jsdom lays nothing out, so the
 * rules themselves are checked; the gallery checks the layout.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const CSS = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "Sidebar", "GroupCounts.css"),
  "utf8"
);

function rule(selector: string): Map<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = CSS.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  expect(m, `rule ${selector}`).not.toBeNull();
  const decls = new Map<string, string>();
  for (const decl of (m as RegExpMatchArray)[1].split(";")) {
    const idx = decl.indexOf(":");
    if (idx >= 0) decls.set(decl.slice(0, idx).trim(), decl.slice(idx + 1).trim());
  }
  return decls;
}

describe("Services group line at the minimum width (#8420)", () => {
  it("never shrinks the group's name for its counts", () => {
    const title = rule(".sidebar-group-line > .sidebar-section-header__title");
    expect(title.get("flex")).toBe("1 0 auto");
    expect(title.get("max-width")).toBe("100%");
  });

  it("lets the counts give way", () => {
    const actions = rule(".sidebar-group-line > .sidebar-section-header__actions");
    expect(actions.get("flex")).toBe("0 1 auto");
    expect(actions.get("min-width")).toBe("0");
    const count = rule(".sidebar-group-count");
    expect(count.get("min-width")).toBe("0");
    expect(count.has("flex-shrink")).toBe(false);
  });

  it("drops whole count parts, never cuts one mid-word (#8501)", () => {
    const count = rule(".sidebar-group-count");
    expect(count.has("text-overflow")).toBe(false);
    expect(count.get("flex-wrap")).toBe("wrap");
    expect(count.get("height")).toBe("1lh");
    expect(count.get("overflow")).toBe("hidden");
    // The empty lead item: even the first part wraps out of sight, whole.
    expect(rule(".sidebar-group-count__lead").get("width")).toBe("0");
    const part = rule(".sidebar-group-count__part");
    expect(part.get("flex")).toBe("none");
    expect(part.get("white-space")).toBe("nowrap");
  });
});

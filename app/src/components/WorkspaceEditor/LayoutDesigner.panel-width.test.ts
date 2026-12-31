/**
 * A layout designer panel keeps a readable width (#9972): four panels at
 * 800x600 cut every tab to "b B…". jsdom does not lay out or cascade, so this
 * pins the rules; the rendered check is tests/visual/workspaceEditor.spec.ts.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "WorkspaceEditor.css"),
  "utf8"
);

/** The declaration block of the rule whose selector is exactly `selector`. */
function ruleBody(selector: string, from = 0): string {
  const start = css.indexOf(`${selector} {`, from);
  expect(start, `rule ${selector} exists`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", start);
  return css.slice(open + 1, css.indexOf("}", open));
}

describe("layout designer panel width (#9972)", () => {
  it("gives a panel a readable minimum width that its tab names do not widen", () => {
    const leaf = ruleBody(".layout-leaf");
    const minWidth = Number(/min-width:\s*(\d+)px;/.exec(leaf)?.[1]);
    expect(minWidth).toBeGreaterThanOrEqual(140);
    expect(leaf).toMatch(/container:\s*layout-leaf\s*\/\s*inline-size;/);
  });

  it("scrolls the layout area sideways instead of squeezing its panels", () => {
    expect(ruleBody(".layout-designer__canvas")).toMatch(/overflow-x:\s*auto;/);
    expect(ruleBody(".layout-designer__canvas > .layout-split-container")).toMatch(
      /min-width:\s*min-content;/
    );
    expect(
      ruleBody(".layout-split-container__content--horizontal > .layout-split-container__child")
    ).toMatch(/min-width:\s*min-content;/);
  });

  it("drops the muted connection name in a narrow panel before cutting the title", () => {
    const query = css.indexOf("@container layout-leaf (max-width:");
    expect(query).toBeGreaterThanOrEqual(0);
    expect(ruleBody(".layout-tab__detail", query)).toMatch(/display:\s*none;/);
  });

  it("keeps an empty panel's Add connection on one line", () => {
    expect(css).not.toMatch(
      /\.layout-leaf__tabs > \.ui-empty \.ui-btn\s*\{[^}]*white-space:\s*normal/
    );
  });
});

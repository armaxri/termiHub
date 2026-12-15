/**
 * The just-saved / just-run marker never looks like a selection (live review
 * history-3, store-2, sidebar-2, workflow-3).
 *
 * It tinted the row with the selection fill plus an accent bar, so two rows read
 * as selected at once. Then it was the accent bar alone, and the product run
 * found the saved row unmarked (#6700). It is the accent bar plus a wash lighter
 * than the selection's, never on the selected row, and both fade out.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "AutomationSidebar.css"),
  "utf8"
);

/** The declarations of every rule whose selector list names `.automation-item--just-saved`. */
function justSavedRules(): string[] {
  return [...css.matchAll(/([^{}]*automation-item--just-saved[^{}]*)\{([^}]*)\}/g)].map(
    (m) => m[2]
  );
}

describe("the just-saved marker", () => {
  it("is an accent bar", () => {
    expect(justSavedRules().join("\n")).toMatch(
      /box-shadow:\s*inset 2px 0 0 var\(--accent-color\)/
    );
  });

  it("does not fill the row like a selection", () => {
    for (const body of justSavedRules()) {
      expect(body).not.toMatch(/--bg-selected|--sidebar-list-item-surface/);
    }
  });

  it("tints the row with its own wash, never on the selected row (#6700)", () => {
    const rule = css.match(
      /\.automation-item--just-saved:not\(\.automation-item--selected\)\s*\{([^}]*)\}/
    );
    expect(rule?.[1]).toMatch(/background:\s*var\(--bg-just-saved\)/);
    // Only that rule paints a fill.
    const fills = justSavedRules().filter((body) => /(^|[\s;])background\s*:\s*var/.test(body));
    expect(fills).toHaveLength(1);
  });

  it("is lighter than the selection's tint", () => {
    const vars = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../styles/variables.css"),
      "utf8"
    );
    const alpha = (token: string) =>
      Number(
        vars.match(
          new RegExp(`${token}:\\s*color-mix\\(in srgb, var\\(--accent-color\\) (\\d+)%`)
        )?.[1]
      );
    expect(alpha("--bg-just-saved")).toBeGreaterThan(0);
    expect(alpha("--bg-just-saved")).toBeLessThan(alpha("--bg-selected-hover"));
  });
});

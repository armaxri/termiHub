/**
 * Opening History left the automation list 150px of 567px (#6700): History
 * grew three parts to the list's one, so of five rows three showed and the
 * third was cut mid-line. The list and an open section share the room half and
 * half, and a list of four rows or more keeps three and a half of them. jsdom
 * does not lay out, so the stylesheet contract is checked; the product run's
 * `automation-sidebar.sections` step measures the real split.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "AutomationSidebar.css"),
  "utf8"
).replace(/\/\*[\s\S]*?\*\//gu, "");

/** Every rule as [selector, declarations]. */
const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/gu)].map(
  (m) => [m[1].replace(/\s+/gu, " ").trim(), m[2]] as const
);

describe("the list and an open section share the sidebar (#6700)", () => {
  it("does not let History grow past the list", () => {
    for (const [selector, body] of rules) {
      if (selector.includes("automation-history")) {
        expect(body, selector).not.toMatch(/flex-grow:\s*[2-9]/u);
      }
    }
  });

  it("keeps three and a half rows of a list of four or more", () => {
    const floor = rules.find(([selector]) =>
      selector
        .replace(/\s+/gu, "")
        .endsWith(
          ".automation-sidebar__list:has(.automation-item~.automation-item~.automation-item~.automation-item)"
        )
    );
    expect(floor?.[1]).toMatch(/min-height:\s*calc\(3\.5 \* var\(--automation-row-height\)\)/u);
  });
});

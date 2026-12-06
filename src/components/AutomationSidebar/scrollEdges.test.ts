/**
 * #6403 review: in the Automations sidebar a row cut by the edge of a scrolled
 * list ("Nightly cleanup" under the Schedules header, a run's details under the
 * status bar) read as hidden, not as continuing. Each scrolled list fades out
 * at its bottom while there is more below: a fade that sticks to the bottom of
 * the view and rests after the last row. jsdom does not paint, so the
 * stylesheet contract is checked.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const here = dirname(fileURLToPath(import.meta.url));
const css = ["AutomationSidebar.css", "HistorySection.css"]
  .map((f) => readFileSync(join(here, f), "utf8"))
  .join("\n")
  .replace(/\/\*[\s\S]*?\*\//gu, "");

/** The declarations of the rule whose selector list includes `selector`. */
function rulesFor(selector: string): string {
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/gu)]
    .filter((m) => m[1].split(",").some((s) => s.trim() === selector))
    .map((m) => m[2])
    .join("\n");
}

describe("scroll edges of the Automations sidebar (#6403 review)", () => {
  for (const list of [".automation-sidebar__list", ".automation-history__list"]) {
    it(`${list} fades out at the bottom while there is more below`, () => {
      const body = rulesFor(`${list}::after`);
      expect(body).toMatch(/position:\s*sticky/u);
      expect(body).toMatch(/bottom:\s*0/u);
      expect(body).toMatch(/linear-gradient\(transparent,\s*var\(--sidebar-bg\)\)/u);
      expect(body).toMatch(/pointer-events:\s*none/u);
    });
  }

  it("fades a list kept short by an open section over two lines (#6448)", () => {
    const body = rulesFor(
      '.automation-sidebar:has(> [data-open="true"])\n  > .automation-sidebar__list:has(> .sidebar-list-item:nth-child(2))::after'
    );
    expect(body).toMatch(/height:\s*calc\(2 \* var\(--spacing-lg\)\)/u);
  });
});

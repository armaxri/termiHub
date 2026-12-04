/**
 * #6403 review: in the Automations sidebar a row cut by the edge of a scrolled
 * list ("Nightly cleanup" under the Schedules header, a run's details under the
 * status bar) read as hidden, not as continuing. Each scrolled list marks an
 * edge with more beyond it: a shade attached to the viewport, covered by one
 * attached to the content at the ends (it shows only while there is more to
 * scroll to). jsdom does not paint, so the stylesheet contract is checked.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const here = dirname(fileURLToPath(import.meta.url));
const css = ["AutomationSidebar.css", "HistorySection.css"]
  .map((f) => readFileSync(join(here, f), "utf8"))
  .join("\n");

/** The declarations of the rule whose selector list includes `selector`. */
function rulesFor(selector: string): string {
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/gu)]
    .filter((m) => m[1].split(",").some((s) => s.trim() === selector))
    .map((m) => m[2])
    .join("\n");
}

describe("scroll edges of the Automations sidebar (#6403 review)", () => {
  for (const list of [".automation-sidebar__list", ".automation-history__list"]) {
    it(`${list} shows a shade at an edge only while there is more beyond it`, () => {
      const body = rulesFor(list);
      // The content-attached covers hide the viewport-attached shades at the ends.
      expect(body).toMatch(/no-repeat local/u);
      expect(body).toMatch(/no-repeat scroll/u);
      expect(body).toMatch(/var\(--sidebar-bg\)/u);
    });
  }
});

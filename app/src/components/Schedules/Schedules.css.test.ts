import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "Schedules.css"), "utf8");

describe("schedule editor summary layout (#9665)", () => {
  it("leaves the summary's row to the shared ModalFootStatus rule", () => {
    // `.schedule-editor__summary` is as specific as `.ui-modal__foot-status` and
    // loads after it: a flex or align-self here overrides the full-width row
    // and puts the summary back beside the buttons.
    const rule = css.match(/\n\.schedule-editor__summary \{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule![1]).not.toMatch(/(^|\s)flex(-basis|-grow|-shrink)?:/);
    expect(rule![1]).not.toMatch(/align-self:/);
    expect(rule![1]).not.toMatch(/order:/);
  });
});

// @vitest-environment node
/**
 * A disabled switch looks disabled (#8323).
 *
 * With credential storage off, the disabled "Save credentials" switch drew
 * like the enabled Favorite switch beside it: only the track tone moved. The
 * shared Toggle now dims its border and knob with `--text-disabled`, the token
 * a disabled checkbox and its label use (#8318, #8061). This guard pins those
 * rules in ui.css; tests/visual/disabledToggle.spec.ts checks the resolved
 * colours differ from an enabled-off switch in every built-in theme.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const UI_CSS = readFileSync(fileURLToPath(new URL("./ui.css", import.meta.url)), "utf8");

/** The declarations of the rule whose whole selector is `selector`. */
function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, "m").exec(UI_CSS)?.[2] ?? "";
}

describe("a disabled switch looks disabled (#8323)", () => {
  it("dims the disabled track's border with the disabled token", () => {
    expect(ruleBody(".ui-toggle:disabled")).toMatch(/border-color:\s*var\(--text-disabled\)/);
  });

  it("dims the disabled knob with the disabled token", () => {
    expect(ruleBody(".ui-toggle:disabled .ui-toggle__thumb")).toMatch(
      /background:\s*var\(--text-disabled\)/
    );
  });

  it("keeps a disabled knob different from the enabled-off knob's token", () => {
    expect(ruleBody(".ui-toggle__thumb")).toMatch(/background:\s*var\(--toggle-off-thumb\)/);
  });
});

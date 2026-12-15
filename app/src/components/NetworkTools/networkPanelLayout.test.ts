import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

/**
 * The network panel is a column flex box that scrolls itself. A child that is
 * a scroll container (overflow other than visible) has a min-height of 0 there,
 * so once the panel overflows it shrinks to nothing: the HTTP monitor showed
 * "Checks: 1" over an empty "Recent checks" table (#6696). jsdom does no
 * layout, so this pins the rule that keeps the table at its own height.
 */
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "NetworkTools.css"), "utf8");

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  return match?.[1] ?? "";
}

describe("network panel layout (#6696)", () => {
  it("the panel is a scrolling column flex box", () => {
    expect(rule(".network-panel")).toMatch(/flex-direction:\s*column/);
    expect(rule(".network-panel")).toMatch(/overflow-y:\s*auto/);
  });

  it("the results table never shrinks to zero height", () => {
    const wrapper = rule(".network-panel__table-wrapper");
    expect(wrapper).toMatch(/overflow-x:\s*auto/);
    expect(wrapper).toMatch(/flex-shrink:\s*0/);
  });
});

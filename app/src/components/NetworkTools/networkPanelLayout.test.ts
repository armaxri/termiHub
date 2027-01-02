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

describe("results tables fit the pane (#9811)", () => {
  it("a value cell breaks a long token instead of widening the table", () => {
    expect(rule(".network-panel__table .network-panel__cell--wrap")).toMatch(
      /overflow-wrap:\s*anywhere/
    );
  });

  it("a host label stays whole and a router's address gets its own line (#10078)", () => {
    expect(rule(".network-panel__host-label")).toMatch(/white-space:\s*nowrap/);
    expect(
      rule(".network-panel__router-name,\n.network-panel__router .network-panel__router-ip")
    ).toMatch(/display:\s*block/);
  });

  it("a short cell and the row actions stay on one line", () => {
    expect(rule(".network-panel__table .network-panel__cell--nowrap")).toMatch(
      /white-space:\s*nowrap/
    );
    expect(rule(".network-panel__table .network-panel__row-actions")).toMatch(
      /white-space:\s*nowrap/
    );
  });

  it("the results bar lays its view controls out in one wrapping row", () => {
    const bar = rule(".network-panel__results-bar");
    expect(bar).toMatch(/display:\s*flex/);
    expect(bar).toMatch(/flex-wrap:\s*wrap/);
  });
});

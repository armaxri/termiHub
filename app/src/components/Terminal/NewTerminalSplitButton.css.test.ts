/**
 * The new-terminal split control's "▾" half (#8979) keeps the app's 24px
 * compact floor (`--control-height-sm`, WCAG 2.2 target size) and sits apart
 * from "+" behind a divider, so a slightly-off click hits the half meant.
 *
 * jsdom lays nothing out, so the stylesheet is read and its tokens resolved.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const fold = (text: string) => text.replace(/\s+/g, " ");
const css = fold(readFileSync("app/src/components/Terminal/TerminalView.css", "utf8"));
const variables = fold(readFileSync("app/src/styles/variables.css", "utf8"));

/** The declarations of the one rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  const open = at + selector.length + 2;
  return css.slice(open, css.indexOf("}", open));
}

/** The px value of `property` in `declarations`, a `var(--token)` resolved. */
function px(declarations: string, property: string): number {
  const value = new RegExp(`(?:^|;) ?${property}: ([^;]+);`).exec(declarations)?.[1].trim();
  expect(value, property).toBeDefined();
  const token = /^var\((--[\w-]+)\)$/.exec(value!)?.[1];
  const raw = token ? new RegExp(`${token}: ([\\d.]+)px;`).exec(variables)?.[1] : value;
  const n = Number.parseFloat(raw ?? "");
  expect(Number.isNaN(n), `${property}: ${value}`).toBe(false);
  return n;
}

describe("the new-terminal '▾' target (#8979)", () => {
  const menu = rule(".terminal-view__split-button .terminal-view__split-button-menu");

  it("is at least 24px wide", () => {
    expect(px(menu, "width")).toBeGreaterThanOrEqual(24);
    expect(px(menu, "min-width")).toBeGreaterThanOrEqual(24);
  });

  it("sits apart from '+' behind a visible divider", () => {
    expect(rule(".terminal-view__split-button")).toMatch(/gap: var\(--spacing-[\w]+\)/);
    const divider = rule(".terminal-view__split-button-divider");
    expect(px(divider, "width")).toBeGreaterThanOrEqual(1);
    expect(divider).toMatch(/background-color: var\(--border-[\w]+\)/);
    const tsx = readFileSync("app/src/components/Terminal/NewTerminalSplitButton.tsx", "utf8");
    expect(tsx).toMatch(/className="terminal-view__split-button-divider"/);
  });
});

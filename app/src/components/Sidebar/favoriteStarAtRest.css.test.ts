/**
 * favorites-1 (#7524): a starred row in the Saved tree shows its filled star
 * at rest, not only on hover, at the row's end, and its name keeps the star's
 * slot. The Favorites group does not, since every row there is a favorite.
 *
 * jsdom applies no :has()/:hover layout, so the stylesheet is read.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("app/src/components/Sidebar/ConnectionList.css", "utf8").replace(
  /\s+/g,
  " "
);

const OUTSIDE_FAVORITES = ".connection-tree__item-row:not(.connection-list__favorites-tree *)";

/** Declarations of every rule whose selector is exactly `selector` (whitespace-folded). */
function rules(selector: string): string[] {
  const out: string[] = [];
  let at = css.indexOf(`${selector} {`);
  while (at !== -1) {
    const open = at + selector.length + 2;
    out.push(css.slice(open, css.indexOf("}", open)));
    at = css.indexOf(`${selector} {`, open);
  }
  return out;
}

describe("starred rows at rest (favorites-1, #7524)", () => {
  it("shows the star outside the Favorites group", () => {
    const shown = rules(`${OUTSIDE_FAVORITES} > .connection-tree__favorite-toggle--starred`);
    expect(shown.some((d) => /display: flex/.test(d))).toBe(true);
  });

  it("puts it at the row's end while Connect is hidden", () => {
    const rest = rules(
      `${OUTSIDE_FAVORITES}:not(:hover, :focus-within) > .connection-tree__favorite-toggle--starred`
    );
    expect(rest.some((d) => /right: var\(--spacing-sm\)/.test(d))).toBe(true);
  });

  it("keeps the star's slot free at the name's end", () => {
    expect(css).toMatch(
      /:has\( > \.connection-tree__favorite-toggle--starred \):not\(:has\(\.connection-tree__item--persistent\)\) \.connection-tree__label\.ui-truncate--middle::after \{ content: ""; flex: 0 0 var\(--row-hover-reserve\);/
    );
  });
});

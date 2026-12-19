/**
 * #8115: a tree row's inline actions keep one order (star, action, "…") in
 * every state, and the "…" is never dropped but by the one narrow-row rule
 * every tree row shares (239px or less, while the row's action shows).
 *
 * jsdom applies no :has()/:hover/@container layout, so the stylesheet is read;
 * the rendered order is pinned by the row tests (`treeRowActionSlots`) and the
 * visual checks (rowActionFocus, backgroundSessionRow).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("app/src/components/Sidebar/ConnectionList.css", "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\s+/g, " ");

const NARROW = "@container tree-row (max-width: 239px) {";

/** [start, end) of every narrow-row container block. */
function narrowBlocks(): [number, number][] {
  const out: [number, number][] = [];
  let at = css.indexOf(NARROW);
  while (at !== -1) {
    let depth = 0;
    let i = at + NARROW.length - 1;
    for (; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}" && --depth === 0) break;
    }
    out.push([at, i]);
    at = css.indexOf(NARROW, i);
  }
  return out;
}

/** Every rule (selector + body) whose body hides its element, with its offset. */
function hidingRules(): { selector: string; at: number }[] {
  const out: { selector: string; at: number }[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    if (/display: none/.test(m[2])) out.push({ selector: m[1].trim(), at: m.index });
  }
  return out;
}

describe("tree row actions (#8115)", () => {
  it("hides the … only in the shared narrow-row rule", () => {
    const blocks = narrowBlocks();
    expect(blocks.length).toBeGreaterThan(0);
    const offenders = hidingRules()
      .filter((r) => /\.connection-tree__more\s*$/.test(r.selector))
      .filter((r) => !blocks.some(([s, e]) => r.at > s && r.at < e))
      .map((r) => r.selector);
    expect(offenders).toEqual([]);
  });

  it("hides the … of a narrow row with Connect and of one with a session's actions alike", () => {
    const narrow = narrowBlocks()
      .map(([s, e]) => css.slice(s, e))
      .join(" ");
    const moreHide = hidingRules()
      .map((r) => r.selector)
      .filter((s) => /\.connection-tree__more$/.test(s) && narrow.includes(s));
    expect(moreHide.some((s) => s.includes("> .connection-tree__connect"))).toBe(true);
    expect(moreHide.some((s) => s.includes("> .connection-tree__persistent-actions"))).toBe(true);
  });

  it("puts a background session's shown star in the row's flow, before its actions", () => {
    expect(css).toMatch(
      /\.connection-tree__item-row:has\(> \.connection-tree__persistent-actions\):is\( :hover, :focus-within, \.ui-row--selected \) > \.connection-tree__favorite-toggle \{ position: static;/
    );
  });
});

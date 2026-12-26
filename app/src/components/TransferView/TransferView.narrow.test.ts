/**
 * #7426: at 800x600 with the sidebar open the transfer view is about 490px
 * wide, and its two panes side by side were 216px each, under the 240px the
 * product run's `files.transfer-view.narrow` step needs for readable names.
 * Below the width two readable panes need, the view stacks them: the remote
 * pane below the local one, each at the view's full width, the copy buttons
 * in a row between them with their arrows pointing down and up.
 *
 * jsdom evaluates no container queries, so the stylesheet's rule is read.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TRANSFER_VIEW_SIDE_BY_SIDE_WIDTH } from "@/hooks/sidebarWidthCap";

const css = readFileSync("app/src/components/TransferView/TransferView.css", "utf8");

/** The narrowest a pane may get side by side (the product run's MIN_PANE_WIDTH). */
const MIN_PANE_WIDTH = 240;
/** The view's padding (2 x --spacing-sm), the panes' gaps (2 x --spacing-xs). */
const VIEW_CHROME = 2 * 8 + 2 * 4;
/** The copy buttons' column: an icon-only small button, with room to spare. */
const ACTIONS_COLUMN = 32;

/** The body of the `@container transfer-view (max-width: …)` block, and its width. */
function stackRule(): { maxWidth: number; body: string } {
  const match = css.match(/@container transfer-view \(max-width: (\d+)px\)\s*\{([\s\S]*?)\n\}/);
  if (!match) throw new Error("no @container transfer-view rule");
  return { maxWidth: Number(match[1]), body: match[2] };
}

/** The declarations of `selector` inside `body`. */
function declarations(body: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = body.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`no rule for ${selector}`);
  return match[1];
}

describe("transfer view in a narrow window (#7426)", () => {
  it("is a size container its panes' layout can follow", () => {
    const view = css.match(/\n\.transfer-view \{([^}]*)\}/)?.[1] ?? "";
    expect(view).toMatch(/container-type:\s*inline-size/);
    expect(view).toMatch(/container-name:\s*transfer-view/);
  });

  it("stacks the panes whenever side by side would leave one under 240px", () => {
    const { maxWidth } = stackRule();
    // Side by side, the widest view that still stacks must be at least what
    // two 240px panes need, so no width shows a pane under 240px.
    const sideBySideNeeds = 2 * MIN_PANE_WIDTH + VIEW_CHROME + ACTIONS_COLUMN;
    expect(maxWidth + 1).toBeGreaterThanOrEqual(sideBySideNeeds);
    // The view at 800x600 with the sidebar open (about 490px) stacks.
    expect(maxWidth).toBeGreaterThanOrEqual(490);
    // A 1280px window with the sidebar open (about 960px) keeps them side by side.
    expect(maxWidth).toBeLessThan(960);
  });

  it("puts the remote pane below the local one and the copy buttons in a row", () => {
    const { body } = stackRule();
    expect(declarations(body, ".transfer-view__panes")).toMatch(/flex-direction:\s*column/);
    expect(declarations(body, ".transfer-view__actions")).toMatch(/flex-direction:\s*row/);
  });

  it("turns the copy arrows to point down to the remote and up to the local pane", () => {
    const { body } = stackRule();
    expect(declarations(body, ".transfer-view__actions svg")).toMatch(
      /transform:\s*rotate\(90deg\)/
    );
  });

  it("names the target pane on the stacked copy buttons (transfer-1, #7524)", () => {
    const { body } = stackRule();
    expect(declarations(body, ".transfer-view__copy-label")).toMatch(/display:\s*inline/);
    // Side by side, the arrows point at the target pane: no label.
    const wide = css.match(/\n\.transfer-view__copy-label \{([^}]*)\}/)?.[1] ?? "";
    expect(wide).toMatch(/display:\s*none/);
  });
});

/**
 * #9054: stacked at 800x600, each pane drew all of its controls (heading,
 * path bar, action row, search, column headers) over one file row. Stacked,
 * the local pane's plain heading goes (the path bar's first segment says which
 * side it is) and the path bar and the action row share one line. The sidebar
 * leaves the row below the width two side-by-side panes need.
 */
describe("stacked transfer panes give their height to the rows (#9054)", () => {
  it("collapses the sidebar at exactly the width where the panes would stack", () => {
    const { maxWidth } = stackRule();
    expect(TRANSFER_VIEW_SIDE_BY_SIDE_WIDTH).toBe(maxWidth + 1);
  });

  it("hides a heading that is only the pane's title", () => {
    const { body } = stackRule();
    expect(declarations(body, ".transfer-pane__header.transfer-pane__header--title")).toMatch(
      /display:\s*none/
    );
  });

  it("puts the path bar and the action row on one line", () => {
    const { body } = stackRule();
    expect(declarations(body, ".file-browser__toolbar.transfer-pane__toolbar")).toMatch(
      /flex-direction:\s*row/
    );
    expect(declarations(body, ".transfer-pane__path")).toMatch(/flex:\s*1/);
  });
});

/**
 * #9061: stacked, each pane's search folds to the shared SidebarSearch's icon
 * at the end of the path and action line until it is used, so the pane keeps
 * that row for its files. Opened, the field takes its own row again.
 */
describe("stacked transfer panes fold their search to an icon (#9061)", () => {
  it("turns the shared search's folding on for both panes", () => {
    const { body } = stackRule();
    const bars = declarations(body, ".transfer-pane__bars");
    expect(bars).toMatch(/--sidebar-search-folded-field:\s*none/);
    expect(bars).toMatch(/--sidebar-search-folded-toggle:\s*inline-flex/);
  });

  it("puts the folded icon on the path and action line, an open field below it", () => {
    const { body } = stackRule();
    expect(declarations(body, ".transfer-pane__bars")).toMatch(/flex-wrap:\s*wrap/);
    expect(declarations(body, ".transfer-pane__bars > *")).toMatch(/flex-basis:\s*100%/);
    expect(declarations(body, ".transfer-pane__bars > .transfer-pane__toolbar")).toMatch(
      /flex:\s*1 1 0/
    );
    expect(declarations(body, ".transfer-pane__bars > .sidebar-search--folded")).toMatch(
      /flex:\s*0 0 auto/
    );
  });

  it("leaves the side-by-side layout as it was: the bar wrapper draws nothing", () => {
    const wide = css.match(/\n\.transfer-pane__bars \{([^}]*)\}/)?.[1] ?? "";
    expect(wide).toMatch(/display:\s*contents/);
  });
});

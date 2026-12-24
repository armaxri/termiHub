/**
 * Find-in-terminal steps against the REAL xterm.js and search addon (#8493):
 * a changed option keeps the current match when it still qualifies, and the
 * current match gets its own mark above the selection.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Terminal as XTerm, type IDecoration, type IDecorationOptions } from "@xterm/xterm";
import { SearchAddon, type ISearchResultChangeEvent } from "@xterm/addon-search";
import { darkTheme } from "@/themes/dark";
import { terminalSearchColors } from "./terminalSearchColors";
import { decorateCurrentMatch, runSearch } from "./terminalSearchSteps";

function writeAsync(term: XTerm, data: string): Promise<void> {
  return new Promise((resolve) => term.write(data, () => resolve()));
}

describe("terminal search steps (real xterm)", () => {
  let term: XTerm;
  let host: HTMLDivElement;
  let addon: SearchAddon;
  let last: ISearchResultChangeEvent | undefined;

  beforeEach(async () => {
    term = new XTerm({ allowProposedApi: true, cols: 80, rows: 24 });
    host = document.createElement("div");
    document.body.appendChild(host);
    addon = new SearchAddon();
    term.loadAddon(addon);
    term.open(host);
    addon.onDidChangeResults((r) => (last = r));
    last = undefined;
    // Three "error"s; the one in "errors" is not a whole word.
    await writeAsync(term, "error one\r\nerrors two\r\nerror three\r\n");
  });

  afterEach(() => {
    term.dispose();
    host.remove();
  });

  it("stays on the current match when Match whole word is toggled and it still qualifies", () => {
    expect(runSearch(addon, "findNext", "error", {})).toBe(true);
    expect(last).toEqual({ resultIndex: 0, resultCount: 3 });

    expect(
      runSearch(addon, "findNext", "error", { wholeWord: true }, { fromCurrentMatch: true })
    ).toBe(true);
    expect(last).toEqual({ resultIndex: 0, resultCount: 2 });
  });

  it("stays on the current match when Match case is toggled and it still qualifies", () => {
    runSearch(addon, "findNext", "error", {});
    runSearch(addon, "findNext", "error", {});
    expect(last).toEqual({ resultIndex: 1, resultCount: 3 });

    runSearch(addon, "findNext", "error", { caseSensitive: true }, { fromCurrentMatch: true });
    expect(last).toEqual({ resultIndex: 1, resultCount: 3 });
  });

  it("moves to the next qualifying match when the current one stops matching", () => {
    runSearch(addon, "findNext", "error", {});
    runSearch(addon, "findNext", "error", {});
    // On "errors" (match 2 of 3), which is not a whole word.
    expect(last).toEqual({ resultIndex: 1, resultCount: 3 });

    runSearch(addon, "findNext", "error", { wholeWord: true }, { fromCurrentMatch: true });
    // "error three", the second whole-word match.
    expect(last).toEqual({ resultIndex: 1, resultCount: 2 });
  });

  it("without re-anchoring, a repeated step moves past the current match (Enter)", () => {
    runSearch(addon, "findNext", "error", {});
    runSearch(addon, "findNext", "error", {});
    expect(last).toEqual({ resultIndex: 1, resultCount: 3 });
  });

  it("marks the current match above the selection with readable text", () => {
    const registered: IDecorationOptions[] = [];
    const original = term.registerDecoration.bind(term);
    term.registerDecoration = (options: IDecorationOptions) => {
      registered.push(options);
      return original(options);
    };
    runSearch(addon, "findNext", "error", {});
    registered.length = 0;
    const colors = terminalSearchColors(darkTheme);

    const mark = decorateCurrentMatch(term, colors);
    expect(mark).toBeDefined();
    expect(registered).toHaveLength(1);
    expect(registered[0]).toMatchObject({
      x: 0,
      width: 5,
      layer: "top",
      backgroundColor: colors.activeMatchBackground,
      foregroundColor: colors.activeMatchForeground,
    });
    mark!.dispose();
  });

  it("drops the mark once the selection moves off the match", () => {
    const decorations: IDecoration[] = [];
    const original = term.registerDecoration.bind(term);
    runSearch(addon, "findNext", "error", {});
    term.registerDecoration = (options: IDecorationOptions) => {
      const decoration = original(options);
      if (decoration) decorations.push(decoration);
      return decoration;
    };
    decorateCurrentMatch(term, terminalSearchColors(darkTheme));
    expect(decorations).toHaveLength(1);
    expect(decorations[0].isDisposed).toBe(false);

    term.select(0, 2, 5);
    expect(decorations[0].isDisposed).toBe(true);
  });

  it("returns no mark when nothing is selected", () => {
    term.clearSelection();
    expect(decorateCurrentMatch(term, terminalSearchColors(darkTheme))).toBeUndefined();
  });
});

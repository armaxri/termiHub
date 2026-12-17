/**
 * Guard (#7929): tabs and tab groups rename inline with the shared pieces of
 * every named item (#7908), `InlineRenameInput` and `useInlineRename`, never a
 * tab-only copy or a modal. Only the zoom overlay, which has no tab strip,
 * keeps the rename dialog.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = resolve(__dirname, "..");
const read = (path: string) => readFileSync(resolve(SRC, path), "utf8");

describe("tab rename uses the shared inline-rename pieces (#7929)", () => {
  it("the tab and the group chip render the shared InlineRenameInput", () => {
    expect(read("Terminal/Tab.tsx")).toMatch(/<InlineRenameInput\b/);
    expect(read("Terminal/TabGroupChips.tsx")).toMatch(/<InlineRenameInput\b/);
  });

  it("the strip and the chips drive it with the shared useInlineRename hook", () => {
    expect(read("Terminal/useTabInlineRename.ts")).toMatch(/useInlineRename\(/);
    expect(read("Terminal/TabBar.tsx")).toMatch(/useTabInlineRename\(/);
    expect(read("SplitView/SplitView.tsx")).toMatch(/useTabInlineRename\(/);
    expect(read("Terminal/TabGroupChips.tsx")).toMatch(/useInlineRename\(/);
  });

  it("the menus use the shared Rename item, which shows F2", () => {
    expect(read("Terminal/TabManagementMenu.tsx")).toMatch(/<RenameMenuItem\b/);
    expect(read("Terminal/TabGroupChips.tsx")).toMatch(/<RenameMenuItem\b/);
  });

  it("no strip path opens a rename modal", () => {
    expect(read("Terminal/TabBar.tsx")).not.toMatch(/RenameDialog/);
    expect(read("Terminal/TabGroupChips.tsx")).not.toMatch(/RenameDialog/);
    // SplitView keeps exactly one: the zoom overlay's, which has no strip.
    const splitView = read("SplitView/SplitView.tsx");
    expect(splitView.match(/<RenameDialog\b/g) ?? []).toHaveLength(1);
    expect(splitView).toMatch(/<RenameDialog[\s\S]*?open=\{zoomRenameOpen\}/);
  });
});

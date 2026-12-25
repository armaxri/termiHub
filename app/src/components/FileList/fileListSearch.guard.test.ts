/**
 * Guard for the file lists' search (#8572, docs/design-system.md, "Empty and no
 * results"): the File browser and the Transfer panes search with the one
 * sidebar search, `SidebarSearch`, and a search that hides every row shows its
 * one no-results block (the query and Clear search), never a hand-made field or
 * a "No files match the filter" line of their own.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const COMPONENTS = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Source with comments removed, so a mention in a comment does not count. */
function code(file: string): string {
  return readFileSync(join(COMPONENTS, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const SEARCHES = ["Sidebar/FileBrowser.tsx", "TransferView/PaneListHeader.tsx"];

describe("the file lists use the one sidebar search (#8572)", () => {
  it.each(SEARCHES)("%s renders SidebarSearch with nothingMatches", (file) => {
    const src = code(file);
    // The tag up to its self-closing end (no prop here holds "/>").
    const tag = /<SidebarSearch\b[\s\S]*?\/>/.exec(src)?.[0] ?? "";
    expect(tag).toMatch(/\bthings="files"/);
    expect(tag).toMatch(/\bnothingMatches=\{/);
    expect(src, "a bare SearchInput").not.toMatch(/<SearchInput\b/);
    expect(src, "a hand-made placeholder").not.toMatch(/placeholder="Filter"/);
    expect(src, "a view's own SidebarNoResults").not.toMatch(/<SidebarNoResults\b/);
  });

  it("the empty file list has no filtered wording of its own", () => {
    const src = code("FileList/FileListEmpty.tsx");
    expect(src).not.toMatch(/noMatch|filtered/);
  });
});

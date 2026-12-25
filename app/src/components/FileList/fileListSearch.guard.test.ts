/**
 * Guard for the file lists' search (#8572, docs/design-system.md, "Empty and no
 * results"): the File browser and the Transfer panes search with the one
 * sidebar search, `SidebarSearch`, and a search that hides every row shows its
 * one no-results block (the query and Clear search), never a hand-made field or
 * a "No files match the filter" line of their own. Their rows highlight the
 * search's match in the name the way every sidebar list does (#8603): the one
 * row look, `FileRowCells`, takes the list's query and marks its
 * `findMatchRange` with the shared highlight, and every list passes it down.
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

  it("the one file row highlights the search's match in its name (#8603)", () => {
    const src = code("Sidebar/FileRowCells.tsx");
    expect(src).toMatch(/findMatchRange\(entry\.name, query\)/);
    const name = /<CutName\b[\s\S]*?\/>/.exec(src)?.[0] ?? "";
    expect(name).toMatch(/\bhighlight=\{nameMatch\}/);
    expect(src, "a highlight of its own").not.toMatch(/<mark\b/);
  });

  // Every list that draws file rows while it is searched.
  const SEARCHED_ROWS = ["Sidebar/FileBrowser.tsx", "TransferView/TransferPane.tsx"];
  it.each(SEARCHED_ROWS)("%s passes its search to every FileRowCells (#8603)", (file) => {
    const tags = code(file).match(/<FileRowCells\b[\s\S]*?\/>/g) ?? [];
    expect(tags.length).toBeGreaterThan(0);
    for (const tag of tags) expect(tag).toMatch(/\bquery=\{/);
  });
});

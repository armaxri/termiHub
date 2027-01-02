/**
 * One implementation for one kind of list (docs/design-system.md, Rule 7;
 * #7911): the File browser and the Transfer panes both render the shared file
 * list, and neither keeps its own navigation, selection, drag or rename.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const COMPONENTS = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) => readFileSync(join(COMPONENTS, file), "utf8");

const SURFACES = ["Sidebar/FileBrowser.tsx", "TransferView/TransferPane.tsx"];

describe("one file list (#7911)", () => {
  it.each(SURFACES)("%s renders the shared list and its rows", (file) => {
    const src = read(file);
    expect(src).toMatch(/from "@\/components\/FileList"/);
    expect(src).toMatch(/\buseFileList\(/);
    expect(src).toMatch(/<FileListRow\b/);
    expect(src).toMatch(/<FileRenameSlot\b/);
    expect(src).toMatch(/<FileListEmpty\b/);
    expect(src).toMatch(/<SelectionCountLine\b/);
  });

  it.each(SURFACES)("%s tells a hidden-only folder from an empty one (#8805)", (file) => {
    const tag = /<FileListEmpty\b[\s\S]*?\/>/.exec(read(file))?.[0] ?? "";
    expect(tag).toMatch(/\bhiddenCount=\{/);
    expect(tag).toMatch(/\bonShowHidden=\{/);
    expect(tag).toMatch(/\bactions=\{/);
  });

  it.each(SURFACES)("%s lets the rename row grow and push the rows below (#10208)", (file) => {
    const tag = /<FileRenameSlot\b[\s\S]*?\/>/.exec(read(file))?.[0] ?? "";
    expect(tag).toMatch(/\bslotRef=\{[^}]*\.slotRef\}/);
  });

  it.each(SURFACES)("%s keeps no list mechanics of its own", (file) => {
    const src = read(file);
    expect(src).not.toMatch(/\buseRovingListNav\b/);
    expect(src).not.toMatch(/\buseVirtualizer\b/);
    expect(src).not.toMatch(/\buseDndContext\b|\buseDraggable\b/);
    expect(src).not.toMatch(/aria-activedescendant/);
    expect(src).not.toMatch(/typeAheadAppend|findTypeAheadIndex/);
  });

  it("drops the per-surface drag, selection and rename modules", () => {
    for (const gone of [
      "Sidebar/fileBrowserDnd.ts",
      "TransferView/paneDnd.ts",
      "TransferView/paneSelection.ts",
      "TransferView/PaneRow.tsx",
    ]) {
      expect(existsSync(join(COMPONENTS, gone)), gone).toBe(false);
    }
    expect(read("TransferView/usePaneFileActions.tsx")).not.toMatch(/kind: "rename"/);
  });
});

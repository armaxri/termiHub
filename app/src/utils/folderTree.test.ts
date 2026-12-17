import { describe, expect, it } from "vitest";
import {
  ensureFolderPath,
  filterFolderTree,
  findFolderByPath,
  flattenFolderTree,
  folderNames,
  folderPath,
  folderPaths,
  itemCountsByFolder,
  withoutHiddenFolders,
  type TreeFolder,
} from "./folderTree";

const folder = (id: string, parentId: string | null = null, isExpanded = true): TreeFolder => ({
  id,
  name: id.toUpperCase(),
  parentId,
  isExpanded,
});
const item = (id: string, folderId?: string | null) => ({ id, name: id, folderId });

const folders = [folder("a"), folder("b", "a"), folder("c", null, false)];
const items = [item("x", "b"), item("y", "c"), item("z"), item("lost", "nowhere")];

const rows = (nodes: { id: string; depth: number }[]) => nodes.map((n) => `${n.id}@${n.depth}`);

describe("the one folder tree (#7907)", () => {
  it("flattens folders before items, honouring each folder's collapse state", () => {
    expect(rows(flattenFolderTree(folders, items, null))).toEqual([
      "a@0",
      "b@1",
      "x@2",
      "c@0",
      "z@0",
      "lost@0",
    ]);
  });

  it("shows an item whose folder is unknown at the top level", () => {
    const node = flattenFolderTree(folders, items, null).find((n) => n.id === "lost");
    expect(node).toMatchObject({ kind: "item", parentId: null });
  });

  it("keeps matches with every folder above them, expanded", () => {
    const filter = filterFolderTree("y", folders, items, (i, q) => i.name.includes(q));
    expect(filter?.matchCount).toBe(1);
    expect(rows(flattenFolderTree(folders, items, filter))).toEqual(["c@0", "y@1"]);
  });

  it("shows a matched folder's whole subtree", () => {
    const filter = filterFolderTree("b", folders, items, () => false);
    expect(rows(flattenFolderTree(folders, items, filter))).toEqual(["a@0", "b@1", "x@2"]);
    expect(filter?.matchedFolderIds).toEqual(new Set(["b"]));
  });

  it("has no filter for an empty query", () => {
    expect(filterFolderTree("  ", folders, items, () => true)).toBeNull();
  });

  it("counts the items in each folder with its subfolders", () => {
    const counts = itemCountsByFolder(folders, items);
    expect(counts.get("a")).toBe(1);
    expect(counts.get("b")).toBe(1);
    expect(counts.get("c")).toBe(1);
  });

  it("names a folder by its path", () => {
    expect(folderPath(folders, "b")).toBe("A / B");
    expect(folderPath(folders, null)).toBe("");
  });

  it("shows a hidden folder's contents in the folder above it", () => {
    const view = withoutHiddenFolders(folders, items, new Set(["a"]));
    expect(view.folders.map((f) => [f.id, f.parentId])).toEqual([
      ["b", null],
      ["c", null],
    ]);
    const hiddenMiddle = withoutHiddenFolders(folders, items, new Set(["b"]));
    expect(hiddenMiddle.items.find((i) => i.id === "x")?.folderId).toBe("a");
  });

  it("changes nothing when no folder is hidden", () => {
    const view = withoutHiddenFolders(folders, items, new Set(["x"]));
    expect(view.folders).toBe(folders);
    expect(view.items).toBe(items);
  });
});

describe("folder paths (#7987)", () => {
  it("names a folder by the names from the top", () => {
    expect(folderNames(folders, "b")).toEqual(["A", "B"]);
    expect(folderNames(folders, undefined)).toEqual([]);
    expect(folderNames(folders, "gone")).toEqual([]);
  });

  it("lists every folder's path, parents first and siblings in order", () => {
    expect(folderPaths(folders)).toEqual([["A"], ["A", "B"], ["C"]]);
  });

  it("finds a folder by its path, telling siblings of other parents apart", () => {
    const tree = [...folders, { ...folder("b2", "c"), name: "B" }];
    expect(findFolderByPath(tree, ["A", "B"])).toBe("b");
    expect(findFolderByPath(tree, ["C", "B"])).toBe("b2");
    expect(findFolderByPath(tree, ["B"])).toBeUndefined();
    expect(findFolderByPath(tree, [], "a")).toBe("a");
  });

  it("creates only the levels that do not exist, once", () => {
    const tree = [...folders];
    let n = 0;
    const create = (parentId: string | null, name: string) => ({
      id: `new${++n}`,
      name,
      parentId,
      isExpanded: true,
    });
    expect(ensureFolderPath(tree, ["A", "B", "Deep"], create)).toBe("new1");
    expect(ensureFolderPath(tree, ["A", "B", "Deep"], create)).toBe("new1");
    expect(ensureFolderPath(tree, ["C", "B"], create)).toBe("new2");
    expect(tree.slice(folders.length).map((f) => [f.name, f.parentId])).toEqual([
      ["Deep", "b"],
      ["B", "c"],
    ]);
  });
});

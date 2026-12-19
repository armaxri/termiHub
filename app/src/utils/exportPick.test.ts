import { describe, expect, it } from "vitest";
import {
  buildPickTree,
  folderChecked,
  missingIncludes,
  pickedIds,
  setPicked,
  type PickNode,
} from "./exportPick";

const folders = [
  { id: "lab", name: "Lab", parentId: null },
  { id: "sw", name: "Switches", parentId: "lab" },
  { id: "empty", name: "Empty", parentId: null },
];
const items = [
  { id: "a", name: "A", folderId: "sw" },
  { id: "b", name: "B", folderId: "lab" },
  { id: "c", name: "C" },
  { id: "d", name: "D", folderId: "gone" },
];

/** The tree as `Lab[Switches[a] b] c d`. */
function shape(nodes: PickNode[]): string {
  return nodes
    .map((n) => (n.kind === "item" ? n.item.id : `${n.folder.name}[${shape(n.children)}]`))
    .join(" ");
}

describe("buildPickTree", () => {
  it("nests items in their folders, folders first, and drops empty folders", () => {
    expect(shape(buildPickTree(items, folders))).toBe("Lab[Switches[a] b] c d");
  });

  it("gives a folder every item below it", () => {
    const [lab] = buildPickTree(items, folders);
    expect(lab.kind === "folder" && lab.itemIds).toEqual(["a", "b"]);
  });

  it("is a flat list without folders", () => {
    expect(shape(buildPickTree(items))).toBe("a b c d");
  });

  it("survives a folder cycle", () => {
    const cyclic = [
      { id: "x", name: "X", parentId: "y" },
      { id: "y", name: "Y", parentId: "x" },
    ];
    expect(shape(buildPickTree([{ id: "a", name: "A", folderId: "x" }], cyclic))).toBe("");
  });
});

describe("ticks", () => {
  const runs: Record<string, string[]> = { a: ["b", "c"], b: ["c"] };
  const includes = (id: string) => runs[id] ?? [];

  it("shows a folder as ticked, mixed or not", () => {
    expect(folderChecked(["a", "b"], new Set(["a", "b"]))).toBe(true);
    expect(folderChecked(["a", "b"], new Set(["a"]))).toBe("indeterminate");
    expect(folderChecked(["a", "b"], new Set())).toBe(false);
  });

  it("ticks what an item runs with it, and unticks only the named ones", () => {
    const on = setPicked(new Set(), ["a"], true, includes);
    expect([...on].sort()).toEqual(["a", "b", "c"]);
    expect([...setPicked(on, ["c"], false, includes)].sort()).toEqual(["a", "b"]);
  });

  it("names the called items a ticked one would leave behind, in list order", () => {
    const ids = ["a", "b", "c", "d"];
    expect(missingIncludes(ids, new Set(["a"]), includes)).toEqual(["b", "c"]);
    expect(missingIncludes(ids, new Set(["a", "b", "c"]), includes)).toEqual([]);
    expect(missingIncludes(ids, new Set(["a"]))).toEqual([]);
  });

  it("exports the whole list as null, a pick as ids in list order", () => {
    expect(pickedIds(["a", "b"], new Set(["b", "a"]))).toBeNull();
    expect(pickedIds(["a", "b", "c"], new Set(["c", "a"]))).toEqual(["a", "c"]);
  });
});

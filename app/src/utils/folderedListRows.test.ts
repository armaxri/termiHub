import { describe, expect, it } from "vitest";
import { folderedListRows } from "./folderedListRows";

const folders = [
  { id: "prod", name: "Prod", parentId: null, isExpanded: true },
  { id: "eu", name: "EU", parentId: "prod", isExpanded: false },
  { id: "lab", name: "Lab", parentId: null, isExpanded: true },
];
const items = [
  { id: "a", folderId: "prod", value: "shop" },
  { id: "b", folderId: "eu", value: "api" },
  { id: "c", folderId: null, value: "blog" },
  { id: "d", folderId: "gone", value: "old" },
];
const names = (rows: ReturnType<typeof folderedListRows<string>>["rows"]) =>
  rows.map((row) =>
    row.type === "folder" ? `${row.folder.name}/${row.depth}` : `${row.value}@${row.depth}`
  );

describe("folderedListRows (#9935)", () => {
  it("lists folders first, then the top's items; an item of a missing folder is at the top", () => {
    const { rows, folderCount } = folderedListRows({
      items,
      folders,
      hidden: new Set(),
      asked: null,
      query: "",
    });
    expect(names(rows)).toEqual(["Prod/0", "EU/1", "shop@1", "Lab/0", "blog@0", "old@0"]);
    expect(folderCount).toBe(3);
    const eu = rows.find((row) => row.type === "folder" && row.folder.id === "eu");
    expect(eu).toMatchObject({ isExpanded: false, count: 1, hasChildren: true });
  });

  it("shows the folders above a match open under a search", () => {
    const { rows } = folderedListRows({
      items,
      folders,
      hidden: new Set(),
      asked: { chip: () => true, matches: (value) => value === "api" },
      query: "api",
    });
    expect(names(rows)).toEqual(["Prod/0", "EU/1", "api@2"]);
  });

  it("puts what a hidden folder holds a level up", () => {
    const { rows, folderCount } = folderedListRows({
      items,
      folders,
      hidden: new Set(["eu"]),
      asked: null,
      query: "",
    });
    expect(names(rows)).toEqual(["Prod/0", "shop@1", "api@1", "Lab/0", "blog@0", "old@0"]);
    expect(folderCount).toBe(2);
  });
});

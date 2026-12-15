import { describe, it, expect } from "vitest";
import type { ConnectionFolder } from "@/types/connection";
import {
  currentFolderPlacement,
  folderDropRefusal,
  folderMoveRefusal,
  folderMoveTargetsFor,
  folderNeighbourPlacement,
  folderSubtreeIds,
  isSelfOrDescendant,
  placeFolder,
  resolveFolderDrop,
} from "./folderMove";

const f = (id: string, name: string, parentId: string | null): ConnectionFolder => ({
  id,
  name,
  parentId,
  isExpanded: true,
});

/** Customers, Customers/A, Prod, Prod/Db, Staging. */
const TREE = [
  f("Customers", "Customers", null),
  f("Customers/A", "A", "Customers"),
  f("Prod", "Prod", null),
  f("Prod/Db", "Db", "Prod"),
  f("Staging", "Staging", null),
];

const roots = (folders: ConnectionFolder[]) =>
  folders.filter((x) => x.parentId === null).map((x) => x.id);

describe("folderMove (#6839)", () => {
  it("isSelfOrDescendant walks the parent chain", () => {
    expect(isSelfOrDescendant(TREE, "Prod", "Prod")).toBe(true);
    expect(isSelfOrDescendant(TREE, "Prod", "Prod/Db")).toBe(true);
    expect(isSelfOrDescendant(TREE, "Prod", "Customers/A")).toBe(false);
    expect(isSelfOrDescendant(TREE, "Prod", null)).toBe(false);
  });

  it("refuses a move into itself or a subfolder, with the reason", () => {
    expect(folderMoveRefusal(TREE, "Prod", "Prod")).toBe(
      "A folder cannot be moved into itself or one of its subfolders"
    );
    expect(folderMoveRefusal(TREE, "Prod", "Prod/Db")).toMatch(/into itself/);
    expect(folderMoveRefusal(TREE, "Prod", "Customers")).toBeNull();
    expect(folderMoveRefusal(TREE, "Prod/Db", null)).toBeNull();
  });

  it("refuses a sibling name clash, naming the place", () => {
    const tree = [...TREE, f("Customers/Prod", "Prod", "Customers")];
    expect(folderMoveRefusal(tree, "Prod", "Customers")).toBe(
      "A folder named “Prod” already exists in “Customers”"
    );
    const top = [...TREE, f("Db", "Db", null)];
    expect(folderMoveRefusal(top, "Prod/Db", null)).toBe(
      "A folder named “Db” already exists at the top level"
    );
  });

  it("refuses unknown folders", () => {
    expect(folderMoveRefusal(TREE, "Nope", null)).toBe("The folder no longer exists");
    expect(folderMoveRefusal(TREE, "Prod", "Nope")).toBe("The target folder no longer exists");
  });

  it("placeFolder re-parents and orders like the backend", () => {
    expect(roots(placeFolder(TREE, "Staging", { parentId: null, index: 0 }))).toEqual([
      "Staging",
      "Customers",
      "Prod",
    ]);
    expect(roots(placeFolder(TREE, "Customers", { parentId: null, index: null }))).toEqual([
      "Prod",
      "Staging",
      "Customers",
    ]);
    const moved = placeFolder(TREE, "Prod", { parentId: "Customers", index: 0 });
    expect(moved.filter((x) => x.parentId === "Customers").map((x) => x.id)).toEqual([
      "Prod",
      "Customers/A",
    ]);
    // Ids stay until the backend answers; the input is not mutated.
    expect(TREE.find((x) => x.id === "Prod")?.parentId).toBeNull();
    expect(placeFolder(TREE, "Nope", { parentId: null, index: 0 })).toBe(TREE);
  });

  it("a move and the undo placement restore the sibling order", () => {
    const from = currentFolderPlacement(TREE, "Prod")!;
    expect(from).toEqual({ parentId: null, index: 1 });
    const there = placeFolder(TREE, "Prod", { parentId: "Customers", index: null });
    const back = placeFolder(there, "Prod", from);
    expect(roots(back)).toEqual(roots(TREE));
  });

  it("neighbour placements move one place and stop at the ends", () => {
    expect(folderNeighbourPlacement(TREE, "Prod", -1)).toEqual({ parentId: null, index: 0 });
    expect(folderNeighbourPlacement(TREE, "Prod", 1)).toEqual({ parentId: null, index: 2 });
    expect(folderNeighbourPlacement(TREE, "Customers", -1)).toBeNull();
    expect(folderNeighbourPlacement(TREE, "Staging", 1)).toBeNull();
    expect(folderNeighbourPlacement(TREE, "Prod/Db", 1)).toBeNull();
    // Down one, through placeFolder: Prod after Staging.
    const down = folderNeighbourPlacement(TREE, "Prod", 1)!;
    expect(roots(placeFolder(TREE, "Prod", down))).toEqual(["Customers", "Staging", "Prod"]);
  });

  it("move targets leave out the folder and its subfolders", () => {
    expect(folderMoveTargetsFor(TREE, "Prod").map((t) => t.id)).toEqual([
      "Customers",
      "Customers/A",
      "Staging",
    ]);
    expect([...folderSubtreeIds(TREE, "Prod")].sort()).toEqual(["Prod", "Prod/Db"]);
  });

  it("resolveFolderDrop: folder nests, root un-nests, no-ops are null", () => {
    expect(resolveFolderDrop(TREE, "Prod", { id: "Customers", type: "folder" })).toEqual({
      parentId: "Customers",
      index: null,
    });
    expect(resolveFolderDrop(TREE, "Prod/Db", { id: "root" })).toEqual({
      parentId: null,
      index: null,
    });
    // On itself, on its current parent, or on a connection row: nothing.
    expect(resolveFolderDrop(TREE, "Prod", { id: "Prod", type: "folder" })).toBeNull();
    expect(resolveFolderDrop(TREE, "Prod/Db", { id: "Prod", type: "folder" })).toBeNull();
    expect(resolveFolderDrop(TREE, "Prod", { id: "root" })).toBeNull();
    expect(resolveFolderDrop(TREE, "Prod", { id: "web", type: "connection" })).toBeNull();
    // A subfolder still resolves, so the store refuses it with the reason.
    expect(resolveFolderDrop(TREE, "Prod", { id: "Prod/Db", type: "folder" })).toEqual({
      parentId: "Prod/Db",
      index: null,
    });
  });
});

describe("folderDropRefusal (#6895)", () => {
  const SELF = "A folder cannot be moved into itself or one of its subfolders";

  it("gives the reason a dragged folder cannot drop on itself or a subfolder", () => {
    expect(folderDropRefusal(TREE, "Prod", { id: "Prod", type: "folder" })).toBe(SELF);
    expect(folderDropRefusal(TREE, "Prod", { id: "Prod/Db", type: "folder" })).toBe(SELF);
  });

  it("gives the reason a same-named sibling blocks the drop", () => {
    const tree = [...TREE, f("Staging/Db", "Db", "Staging")];
    expect(folderDropRefusal(tree, "Prod/Db", { id: "Staging", type: "folder" })).toBe(
      "A folder named “Db” already exists in “Staging”"
    );
    const clash = [...TREE, f("Customers/Prod", "Prod", "Customers")];
    expect(folderDropRefusal(clash, "Customers/Prod", { id: "root" })).toBe(
      "A folder named “Prod” already exists at the top level"
    );
  });

  it("gives no reason where the folder can go, or the drop does nothing", () => {
    expect(folderDropRefusal(TREE, "Prod", { id: "Staging", type: "folder" })).toBeNull();
    expect(folderDropRefusal(TREE, "Prod/Db", { id: "root" })).toBeNull();
    // Its own parent and a connection row: nothing happens, nothing to explain.
    expect(folderDropRefusal(TREE, "Prod/Db", { id: "Prod", type: "folder" })).toBeNull();
    expect(folderDropRefusal(TREE, "Prod", { id: "conn-1", type: "connection" })).toBeNull();
    expect(folderDropRefusal(TREE, "Prod", null)).toBeNull();
  });
});

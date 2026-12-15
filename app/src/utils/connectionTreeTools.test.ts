import { describe, expect, it } from "vitest";

import type { ConnectionFolder, SavedConnection } from "@/types/connection";
import {
  connectionCountLabel,
  connectionCountsByFolder,
  currentLevelOrder,
  naturalNameCompare,
  orderSiblingFolders,
  reorderWithinSlots,
  siblingMoves,
  sortedLevelOrder,
} from "./connectionTreeTools";
import { placeFolder } from "./folderMove";

function folder(id: string, name: string, parentId: string | null = null): ConnectionFolder {
  return { id, name, parentId, isExpanded: false };
}

function conn(id: string, name: string, folderId: string | null = null): SavedConnection {
  return {
    id,
    name,
    folderId,
    config: { type: "local", config: {} },
  } as SavedConnection;
}

describe("naturalNameCompare", () => {
  it("orders numbers by value and ignores case", () => {
    const names = ["host10", "Host2", "host1", "alpha", "Beta"];
    expect([...names].sort(naturalNameCompare)).toEqual([
      "alpha",
      "Beta",
      "host1",
      "Host2",
      "host10",
    ]);
  });

  it("breaks ties on names equal but for case deterministically", () => {
    expect(naturalNameCompare("web", "Web")).not.toBe(0);
    expect(naturalNameCompare("web", "Web")).toBe(-naturalNameCompare("Web", "web"));
  });
});

describe("connectionCountsByFolder", () => {
  it("counts connections in the folder and every subfolder below it", () => {
    const folders = [
      folder("a", "A"),
      folder("b", "B", "a"),
      folder("c", "C", "b"),
      folder("e", "E"),
    ];
    const connections = [
      conn("1", "one", "a"),
      conn("2", "two", "b"),
      conn("3", "three", "c"),
      conn("4", "four", "c"),
      conn("5", "root"),
    ];
    const counts = connectionCountsByFolder(folders, connections);
    expect(counts.get("a")).toBe(4);
    expect(counts.get("b")).toBe(3);
    expect(counts.get("c")).toBe(2);
    expect(counts.get("e")).toBe(0);
  });

  it("survives a parent cycle", () => {
    const folders = [folder("a", "A", "b"), folder("b", "B", "a")];
    const counts = connectionCountsByFolder(folders, [conn("1", "x", "a")]);
    expect(counts.get("a")).toBe(1);
    expect(counts.get("b")).toBe(1);
  });

  it("labels singular and plural", () => {
    expect(connectionCountLabel(1)).toBe("1 connection");
    expect(connectionCountLabel(0)).toBe("0 connections");
    expect(connectionCountLabel(12)).toBe("12 connections");
  });
});

describe("reorderWithinSlots", () => {
  it("puts the group into its own slots and leaves the rest", () => {
    expect(reorderWithinSlots(["x", "c", "y", "a", "b"], ["a", "b", "c"])).toEqual([
      "x",
      "a",
      "y",
      "b",
      "c",
    ]);
  });

  it("ignores unknown ids", () => {
    expect(reorderWithinSlots(["b", "a"], ["gone", "a", "b"])).toEqual(["a", "b"]);
  });
});

describe("sortedLevelOrder", () => {
  const folders = [
    folder("f10", "Site 10"),
    folder("f2", "Site 2"),
    folder("sub-z", "z", "f2"),
    folder("sub-a", "a", "f2"),
  ];
  const connections = [
    conn("r10", "web10"),
    conn("in", "inner", "f2"),
    conn("r2", "web2"),
    conn("rA", "Api"),
  ];

  it("sorts the root's folders and connections naturally, leaving deeper levels", () => {
    const order = sortedLevelOrder(folders, connections, null);
    expect(order.folderIds).toEqual(["f2", "f10"]);
    expect(order.connectionIds).toEqual(["rA", "r2", "r10"]);
  });

  it("leaves the current order in the same shape", () => {
    expect(currentLevelOrder(folders, connections, null)).toEqual({
      folderIds: ["f10", "f2"],
      connectionIds: ["r10", "r2", "rA"],
    });
  });

  it("sorts one folder's subfolders", () => {
    expect(sortedLevelOrder(folders, connections, "f2").folderIds).toEqual(["sub-a", "sub-z"]);
  });
});

describe("folder sibling order", () => {
  const folders = [folder("c", "C"), folder("x", "X", "c"), folder("a", "A"), folder("b", "B")];

  it("orders the siblings in place", () => {
    expect(orderSiblingFolders(folders, null, ["a", "b", "c"]).map((f) => f.id)).toEqual([
      "a",
      "x",
      "b",
      "c",
    ]);
  });

  it("plans move_folder calls that reach the order, skipping folders in place", () => {
    const moves = siblingMoves(folders, null, ["a", "b", "c"]);
    let result = folders;
    for (const move of moves) {
      result = placeFolder(result, move.folderId, { parentId: null, index: move.index });
    }
    expect(result.filter((f) => f.parentId === null).map((f) => f.id)).toEqual(["a", "b", "c"]);
    expect(siblingMoves(folders, null, ["c", "a", "b"])).toEqual([]);
  });
});

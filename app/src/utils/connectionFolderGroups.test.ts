import type { ConnectionFolder, SavedConnection } from "@/types/connection";
import { groupConnectionsByFolder } from "./connectionFolderGroups";

function folder(id: string, name: string, parentId: string | null = null): ConnectionFolder {
  return { id, name, parentId, isExpanded: false } as ConnectionFolder;
}

function conn(id: string, name: string, folderId: string | null = null): SavedConnection {
  return { id, name, folderId, config: { type: "ssh", config: {} } } as unknown as SavedConnection;
}

const FOLDERS = [folder("work", "Work"), folder("dev", "Dev", "work"), folder("home", "Home")];
const CONNS = [
  conn("a", "alpha", "dev"),
  conn("b", "bravo", "home"),
  conn("c", "charlie"),
  conn("d", "delta", "work"),
  conn("e", "echo", "missing-folder"),
];

describe("groupConnectionsByFolder (#9305)", () => {
  it("lists everything in the sidebar's tree order, collapsed folders included", () => {
    const { ungrouped, groups } = groupConnectionsByFolder(FOLDERS, CONNS, "");
    expect(ungrouped.map((c) => c.id)).toEqual(["c", "e"]);
    expect(groups.map((g) => [g.label, g.connections.map((c) => c.id)])).toEqual([
      ["Work / Dev", ["a"]],
      ["Work", ["d"]],
      ["Home", ["b"]],
    ]);
  });

  it("keeps a folder's whole subtree when its name matches", () => {
    const { ungrouped, groups } = groupConnectionsByFolder(FOLDERS, CONNS, "work");
    expect(ungrouped).toEqual([]);
    expect(groups.map((g) => g.folderId)).toEqual(["dev", "work"]);
  });

  it("keeps only matching connections otherwise", () => {
    const { ungrouped, groups } = groupConnectionsByFolder(FOLDERS, CONNS, "bra");
    expect(ungrouped).toEqual([]);
    expect(groups.map((g) => g.connections.map((c) => c.id))).toEqual([["b"]]);
  });
});

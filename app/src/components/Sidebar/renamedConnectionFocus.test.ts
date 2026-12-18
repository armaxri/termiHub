import { describe, expect, it } from "vitest";
import { renamedConnectionTarget, type RenamedConnectionFocus } from "./renamedConnectionFocus";

const focus: RenamedConnectionFocus = { from: "old", folderId: "f", name: "new" };

describe("renamedConnectionTarget", () => {
  it("finds the re-keyed row by folder and new name before the save resolves (#8103)", () => {
    const rows = [
      // The old row already shows the new name (the optimistic overlay).
      { id: "old", name: "new", folderId: "f" },
      { id: "f/new", name: "new", folderId: "f" },
    ];
    expect(renamedConnectionTarget(focus, rows)).toBe("f/new");
  });

  it("waits while only the old row shows", () => {
    expect(renamedConnectionTarget(focus, [{ id: "old", name: "new", folderId: "f" }])).toBeNull();
  });

  it("ignores a row of the same name in another folder", () => {
    expect(
      renamedConnectionTarget(focus, [{ id: "g/new", name: "new", folderId: "g" }])
    ).toBeNull();
  });

  it("follows the persisted id once the save resolved", () => {
    const resolved = { ...focus, to: "persisted" };
    expect(renamedConnectionTarget(resolved, [{ id: "f/new", name: "new", folderId: "f" }])).toBe(
      null
    );
    expect(
      renamedConnectionTarget(resolved, [{ id: "persisted", name: "new", folderId: "f" }])
    ).toBe("persisted");
  });
});

/** The one file list's cursor keys (#7911). */
import { describe, it, expect } from "vitest";
import { nextFileListCursor } from "./fileListKeys";

describe("nextFileListCursor", () => {
  it("moves and clamps with the arrow keys", () => {
    expect(nextFileListCursor("ArrowDown", 0, 4)).toBe(1);
    expect(nextFileListCursor("ArrowDown", 3, 4)).toBe(3);
    expect(nextFileListCursor("ArrowUp", 0, 4)).toBe(0);
    expect(nextFileListCursor("ArrowUp", 2, 4)).toBe(1);
  });

  it("jumps with Home/End and pages by ten", () => {
    expect(nextFileListCursor("Home", 2, 4)).toBe(0);
    expect(nextFileListCursor("End", 0, 4)).toBe(3);
    expect(nextFileListCursor("PageDown", 0, 40)).toBe(10);
    expect(nextFileListCursor("PageUp", 5, 40)).toBe(0);
  });

  it("ignores other keys and empty lists", () => {
    expect(nextFileListCursor("Enter", 0, 4)).toBeNull();
    expect(nextFileListCursor("ArrowDown", 0, 0)).toBeNull();
  });
});

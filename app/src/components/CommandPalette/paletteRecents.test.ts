import { describe, it, expect } from "vitest";
import {
  MAX_PALETTE_RECENTS,
  nextPaletteRecents,
  restoredPaletteRecents,
  sanitizePaletteRecents,
} from "./paletteRecents";

describe("paletteRecents (#6676)", () => {
  it("moves a pick to the front without repeating it", () => {
    expect(nextPaletteRecents(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
  });

  it("drops the oldest past the cap", () => {
    const full = ["a", "b", "c", "d", "e"];
    expect(nextPaletteRecents(full, "f")).toEqual(["f", "a", "b", "c", "d"]);
    expect(nextPaletteRecents(full, "f")).toHaveLength(MAX_PALETTE_RECENTS);
  });

  it("prunes keys whose target is gone", () => {
    expect(nextPaletteRecents(["a", "gone", "b"], "c", (k) => k === "gone")).toEqual([
      "c",
      "a",
      "b",
    ]);
  });

  it("reads a stored list defensively", () => {
    expect(sanitizePaletteRecents(undefined)).toEqual([]);
    expect(sanitizePaletteRecents("x")).toEqual([]);
    expect(sanitizePaletteRecents(["a", 3, "", "a", "b", "c", "d", "e", "f"])).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
  });

  it("puts a removed pick back where it was, after the list changed (#9780)", () => {
    expect(restoredPaletteRecents(["a", "c"], "b", 1)).toEqual(["a", "b", "c"]);
    // A list that shrank meanwhile takes it at its end.
    expect(restoredPaletteRecents([], "b", 3)).toEqual(["b"]);
    // Picked again meanwhile: it is not listed twice.
    expect(restoredPaletteRecents(["b", "a"], "b", 1)).toEqual(["b", "a"]);
    // A full list keeps the cap.
    expect(restoredPaletteRecents(["a", "c", "d", "e", "f"], "b", 1)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
  });
});

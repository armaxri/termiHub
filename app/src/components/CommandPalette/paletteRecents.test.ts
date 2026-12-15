import { describe, it, expect } from "vitest";
import { MAX_PALETTE_RECENTS, nextPaletteRecents, sanitizePaletteRecents } from "./paletteRecents";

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
});

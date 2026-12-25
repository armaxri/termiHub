import { describe, it, expect } from "vitest";
import { nextRovingIndex } from "./rovingTablist";

describe("nextRovingIndex — the one roving rule (#8594)", () => {
  it("moves with Left/Right in a row, wrapping, and ignores Up/Down", () => {
    expect(nextRovingIndex("ArrowRight", 0, 3)).toBe(1);
    expect(nextRovingIndex("ArrowRight", 2, 3)).toBe(0);
    expect(nextRovingIndex("ArrowLeft", 0, 3)).toBe(2);
    expect(nextRovingIndex("ArrowDown", 0, 3)).toBe(-1);
  });

  it("moves with Up/Down in a column, wrapping, and ignores Left/Right", () => {
    expect(nextRovingIndex("ArrowDown", 1, 3, "vertical")).toBe(2);
    expect(nextRovingIndex("ArrowDown", 2, 3, "vertical")).toBe(0);
    expect(nextRovingIndex("ArrowUp", 0, 3, "vertical")).toBe(2);
    expect(nextRovingIndex("ArrowRight", 0, 3, "vertical")).toBe(-1);
  });

  it("jumps with Home/End in either orientation", () => {
    expect(nextRovingIndex("Home", 2, 4, "vertical")).toBe(0);
    expect(nextRovingIndex("End", 0, 4)).toBe(3);
  });

  it("does nothing for other keys or a current index outside the group", () => {
    expect(nextRovingIndex("Enter", 0, 3)).toBe(-1);
    expect(nextRovingIndex("ArrowRight", -1, 3)).toBe(-1);
    expect(nextRovingIndex("ArrowRight", 0, 0)).toBe(-1);
  });
});

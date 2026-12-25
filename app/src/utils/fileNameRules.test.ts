/** The shared file and folder name rules (#8803). */
import { describe, it, expect } from "vitest";
import { entryNameError } from "./fileNameRules";

describe("entryNameError", () => {
  const existing = ["a.txt", "docs"];

  it("accepts a fresh name and the entry's own name", () => {
    expect(entryNameError("b.txt", existing)).toBeNull();
    expect(entryNameError("a.txt", existing, "a.txt")).toBeNull();
  });

  it("rejects empty, dot, separator and clashing names", () => {
    expect(entryNameError("  ", existing)).toBe("Enter a name.");
    expect(entryNameError(".", existing)).toMatch(/not a valid name/);
    expect(entryNameError("..", existing)).toMatch(/not a valid name/);
    expect(entryNameError("a/b", existing)).toMatch(/cannot contain/);
    expect(entryNameError("a\\b", existing)).toMatch(/cannot contain/);
    expect(entryNameError("docs", existing, "a.txt")).toMatch(/already exists/);
    expect(entryNameError(" docs ", existing)).toBe("“docs” already exists here.");
  });
});

import { describe, it, expect } from "vitest";
import { editorModelPath } from "./editorModelPath";

describe("editorModelPath (#9225)", () => {
  it("gives two tabs with the same file name different models", () => {
    expect(editorModelPath("tab-a", "config.yml", false)).not.toBe(
      editorModelPath("tab-b", "config.yml", false)
    );
  });

  it("gives every instance of one tab the same model", () => {
    expect(editorModelPath("tab-a", "config.yml", false)).toBe(
      editorModelPath("tab-a", "config.yml", false)
    );
  });

  it("ends a file tab's path in the file name", () => {
    expect(editorModelPath("tab-a", "config.yml", false)).toMatch(/\/config\.yml$/);
  });

  it("keeps a scratch tab's path independent of its name", () => {
    expect(editorModelPath("tab-s", "untitled", true)).toBe(
      editorModelPath("tab-s", "notes.md", true)
    );
  });
});

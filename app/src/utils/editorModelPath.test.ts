import { describe, it, expect } from "vitest";
import { editorModelPath, isEditorModelOfTab } from "./editorModelPath";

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

describe("isEditorModelOfTab (#9227)", () => {
  it("matches the tab's file and scratch paths, as given and as Monaco parses them", () => {
    expect(isEditorModelOfTab(editorModelPath("tab-a", "config.yml", false), "tab-a")).toBe(true);
    expect(isEditorModelOfTab("/tab/tab-a/config.yml", "tab-a")).toBe(true);
    expect(isEditorModelOfTab("/tab/tab-a/renamed.yml", "tab-a")).toBe(true);
    expect(isEditorModelOfTab(editorModelPath("tab-s", "x", true), "tab-s")).toBe(true);
    expect(isEditorModelOfTab("/tab/a b/c.txt", "a b")).toBe(true);
  });

  it("does not match another tab, even one whose id starts the same", () => {
    expect(isEditorModelOfTab("/tab/tab-ab/config.yml", "tab-a")).toBe(false);
    expect(isEditorModelOfTab("/scratch/tab-ab", "tab-a")).toBe(false);
    expect(isEditorModelOfTab("/other/tab-a/config.yml", "tab-a")).toBe(false);
  });
});

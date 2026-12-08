import { describe, it, expect } from "vitest";
import {
  BULK_NAMES_SHOWN,
  bulkCountFor,
  bulkNamesList,
  extendSelectionDelta,
  isToggleSelectKey,
} from "./connectionSelection";

const key = (
  k: string,
  mods: Partial<Record<"shiftKey" | "ctrlKey" | "metaKey" | "altKey", boolean>> = {}
) => ({
  key: k,
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  ...mods,
});

describe("connectionSelection (#6838)", () => {
  it("bulkCountFor is the selection size only for a row in a multi-selection", () => {
    expect(bulkCountFor(new Set(), "a")).toBe(0);
    expect(bulkCountFor(new Set(["a"]), "a")).toBe(0);
    expect(bulkCountFor(new Set(["a", "b"]), "c")).toBe(0);
    expect(bulkCountFor(new Set(["a", "b", "c"]), "b")).toBe(3);
  });

  it("bulkNamesList quotes up to five names, then +N more", () => {
    expect(bulkNamesList(["a", "b"])).toBe("“a”, “b”");
    const seven = ["1", "2", "3", "4", "5", "6", "7"];
    expect(BULK_NAMES_SHOWN).toBe(5);
    expect(bulkNamesList(seven)).toBe("“1”, “2”, “3”, “4”, “5” +2 more");
    expect(bulkNamesList(seven.slice(0, 5))).toBe("“1”, “2”, “3”, “4”, “5”");
  });

  it("isToggleSelectKey is Space with Ctrl or Cmd only", () => {
    expect(isToggleSelectKey(key(" ", { ctrlKey: true }))).toBe(true);
    expect(isToggleSelectKey(key(" ", { metaKey: true }))).toBe(true);
    expect(isToggleSelectKey(key(" "))).toBe(false);
    expect(isToggleSelectKey(key("a", { ctrlKey: true }))).toBe(false);
  });

  it("extendSelectionDelta is plain Shift+Up/Down, not the Ctrl/Cmd+Shift move keys", () => {
    expect(extendSelectionDelta(key("ArrowDown", { shiftKey: true }))).toBe(1);
    expect(extendSelectionDelta(key("ArrowUp", { shiftKey: true }))).toBe(-1);
    expect(extendSelectionDelta(key("ArrowDown"))).toBeNull();
    expect(extendSelectionDelta(key("ArrowDown", { shiftKey: true, ctrlKey: true }))).toBeNull();
    expect(extendSelectionDelta(key("ArrowDown", { shiftKey: true, metaKey: true }))).toBeNull();
    expect(extendSelectionDelta(key("ArrowDown", { shiftKey: true, altKey: true }))).toBeNull();
    expect(extendSelectionDelta(key("Home", { shiftKey: true }))).toBeNull();
  });
});

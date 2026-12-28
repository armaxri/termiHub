import { describe, it, expect } from "vitest";
import {
  BULK_NAMES_SHOWN,
  bulkCountFor,
  bulkNamesList,
  connectionClipboardKey,
  extendSelectionDelta,
  isForeignEscape,
  isToggleSelectKey,
  selectedConnectionsInOrder,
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

describe("connectionClipboardKey (#6841)", () => {
  it("maps Ctrl/Cmd+D, C and V, in either case", () => {
    expect(connectionClipboardKey(key("d", { ctrlKey: true }))).toBe("duplicate");
    expect(connectionClipboardKey(key("D", { metaKey: true }))).toBe("duplicate");
    expect(connectionClipboardKey(key("c", { metaKey: true }))).toBe("copy");
    expect(connectionClipboardKey(key("v", { ctrlKey: true }))).toBe("paste");
  });

  it("ignores the plain letters, Shift or Alt combos and other keys", () => {
    expect(connectionClipboardKey(key("d"))).toBeNull();
    expect(connectionClipboardKey(key("d", { ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(connectionClipboardKey(key("c", { metaKey: true, altKey: true }))).toBeNull();
    expect(connectionClipboardKey(key("a", { ctrlKey: true }))).toBeNull();
  });
});

describe("selectedConnectionsInOrder (#8464)", () => {
  const all = [{ id: "a" }, { id: "b" }, { id: "c" }];
  it("keeps the selection's order", () => {
    expect(selectedConnectionsInOrder(["c", "a"], all)).toEqual([{ id: "c" }, { id: "a" }]);
  });
  it("skips ids that have no connection and repeated ids", () => {
    expect(selectedConnectionsInOrder(["b", "gone", "b"], all)).toEqual([{ id: "b" }]);
  });
});

describe("isForeignEscape (#9721)", () => {
  const row = document.createElement("div");
  const cell = document.createElement("span");
  const input = document.createElement("input");
  row.append(cell, input);
  const portaled = document.createElement("div");
  const escape = (target: EventTarget | null, defaultPrevented = false, k = "Escape") => ({
    key: k,
    defaultPrevented,
    target,
    currentTarget: row,
  });

  it("leaves an Escape pressed on the list's own row to the list", () => {
    expect(isForeignEscape(escape(row))).toBe(false);
    expect(isForeignEscape(escape(cell))).toBe(false);
  });

  it("is never about another key", () => {
    expect(isForeignEscape(escape(portaled, true, "ArrowDown"))).toBe(false);
  });

  it("is foreign when a dialog or menu already handled it", () => {
    expect(isForeignEscape(escape(row, true))).toBe(true);
  });

  it("is foreign when it came from a portal outside the row", () => {
    expect(isForeignEscape(escape(portaled))).toBe(true);
    expect(isForeignEscape(escape(null))).toBe(true);
  });

  it("is foreign when it was typed in a text field", () => {
    expect(isForeignEscape(escape(input))).toBe(true);
  });
});

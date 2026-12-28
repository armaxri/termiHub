import { describe, it, expect, vi } from "vitest";
import {
  BULK_NAMES_SHOWN,
  bulkCountFor,
  bulkNamesList,
  connectionClipboardKey,
  extendSelectionDelta,
  handleSelectionKey,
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

  it("asks the shared text-field check: a checkbox's Escape is the list's (#9723)", () => {
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    row.append(checkbox, editable);
    expect(isForeignEscape(escape(checkbox))).toBe(false);
    expect(isForeignEscape(escape(editable))).toBe(true);
    checkbox.remove();
    editable.remove();
  });
});

describe("handleSelectionKey (#9723)", () => {
  const items = ["a", "folder", "b", "c"];
  const idOf = (item: string) => (item === "folder" ? null : item);
  function setup(index: number) {
    const selection = { extendTo: vi.fn(), toggleItem: vi.fn() };
    const focusRow = vi.fn();
    return { selection, focusRow, ctx: { items, index, idOf, selection, focusRow } };
  }
  const key = (k: string, mods: Partial<KeyboardEventInit> = {}) => ({
    key: k,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...mods,
    preventDefault: vi.fn(),
  });

  it("Shift+ArrowDown moves focus on and extends the selection to the next row", () => {
    const { selection, focusRow, ctx } = setup(2);
    const e = key("ArrowDown", { shiftKey: true });
    expect(handleSelectionKey(e, ctx)).toBe(true);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(focusRow).toHaveBeenCalledWith(3);
    expect(selection.extendTo).toHaveBeenCalledWith("c", "b");
  });

  it("Shift+ArrowUp onto a folder moves focus without selecting it", () => {
    const { selection, focusRow, ctx } = setup(2);
    expect(handleSelectionKey(key("ArrowUp", { shiftKey: true }), ctx)).toBe(true);
    expect(focusRow).toHaveBeenCalledWith(1);
    expect(selection.extendTo).not.toHaveBeenCalled();
  });

  it("stops at the list's ends", () => {
    const { focusRow, ctx } = setup(3);
    expect(handleSelectionKey(key("ArrowDown", { shiftKey: true }), ctx)).toBe(true);
    expect(focusRow).not.toHaveBeenCalled();
  });

  it("Ctrl/Cmd+Space toggles the focused row, never a folder", () => {
    const { selection, ctx } = setup(0);
    expect(handleSelectionKey(key(" ", { ctrlKey: true }), ctx)).toBe(true);
    expect(handleSelectionKey(key(" ", { metaKey: true }), { ...ctx, index: 1 })).toBe(true);
    expect(selection.toggleItem).toHaveBeenCalledTimes(1);
    expect(selection.toggleItem).toHaveBeenCalledWith("a");
  });

  it("leaves every other key alone", () => {
    const { selection, focusRow, ctx } = setup(0);
    for (const e of [
      key("ArrowDown"),
      key(" "),
      key("ArrowDown", { shiftKey: true, altKey: true }),
    ])
      expect(handleSelectionKey(e, ctx)).toBe(false);
    expect(selection.extendTo).not.toHaveBeenCalled();
    expect(focusRow).not.toHaveBeenCalled();
  });
});

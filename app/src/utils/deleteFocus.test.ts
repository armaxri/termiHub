/**
 * The one focus path after a list delete (#9723): the next row, else the
 * previous one, else the list; and after Undo, the restored row.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureDeleteFocus, followDeleteFocus } from "./deleteFocus";

let list: HTMLDivElement;

function makeList(ids: string[]): HTMLElement[] {
  list = document.createElement("div");
  list.setAttribute("role", "tree");
  document.body.appendChild(list);
  return ids.map((id) => addRow(id));
}

function addRow(id: string, before?: Element | null): HTMLElement {
  const row = document.createElement("button");
  row.setAttribute("role", "treeitem");
  row.dataset.testid = `item-${id}`;
  list.insertBefore(row, before ?? null);
  return row;
}

const testIds = (...ids: string[]) => ids.map((id) => `item-${id}`);
const byId = (id: string) => list.querySelector<HTMLElement>(`[data-testid="item-${id}"]`);

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
  vi.useRealTimers();
  list?.remove();
  (document.activeElement as HTMLElement | null)?.blur?.();
});

describe("captureDeleteFocus", () => {
  it("is nothing when no removed row is in the list", () => {
    makeList(["a", "b"]);
    expect(captureDeleteFocus(list, testIds("x"))).toBeUndefined();
    expect(captureDeleteFocus(null, testIds("a"))).toBeUndefined();
  });

  it("resolves to the focused removed row while it is still rendered", () => {
    const rows = makeList(["a", "b", "c"]);
    rows[1].focus();
    const focus = captureDeleteFocus(list, testIds("b"))!;
    expect(focus.after()).toBe(rows[1]);
  });

  it("moves to the next row once the row is gone", () => {
    const rows = makeList(["a", "b", "c"]);
    rows[1].focus();
    const focus = captureDeleteFocus(list, testIds("b"))!;
    rows[1].remove();
    expect(focus.after()).toBe(rows[2]);
  });

  it("skips every removed row of a bulk delete: the next row after them", () => {
    const rows = makeList(["a", "b", "c", "d", "e"]);
    rows[2].focus();
    const focus = captureDeleteFocus(list, testIds("b", "c", "d"))!;
    for (const row of rows.slice(1, 4)) row.remove();
    expect(focus.after()).toBe(rows[4]);
  });

  it("takes the previous row when nothing follows", () => {
    const rows = makeList(["a", "b", "c"]);
    rows[2].focus();
    const focus = captureDeleteFocus(list, testIds("b", "c"))!;
    rows[1].remove();
    rows[2].remove();
    expect(focus.after()).toBe(rows[0]);
  });

  it("takes the list when no row is left, and makes it focusable", () => {
    const rows = makeList(["a", "b"]);
    rows[0].focus();
    const focus = captureDeleteFocus(list, testIds("a", "b"))!;
    rows.forEach((row) => row.remove());
    expect(focus.after()).toBe(list);
    expect(list.getAttribute("tabindex")).toBe("-1");
  });

  // #9846: the list's empty state shows in its place; its first action takes focus.
  it("takes the empty state's first action when no row is left", () => {
    const rows = makeList(["a"]);
    rows[0].focus();
    const focus = captureDeleteFocus(list, testIds("a"))!;
    rows[0].remove();
    const empty = document.createElement("div");
    empty.className = "ui-empty ui-empty--sidebar";
    const disabled = document.createElement("button");
    disabled.disabled = true;
    const first = document.createElement("button");
    empty.append(disabled, first, document.createElement("button"));
    list.appendChild(empty);
    expect(focus.after()).toBe(first);
  });

  it("anchors on the first removed row when focus is elsewhere (a menu)", () => {
    const rows = makeList(["a", "b", "c", "d"]);
    const focus = captureDeleteFocus(list, testIds("c", "b"))!;
    rows[1].remove();
    rows[2].remove();
    expect(focus.after()).toBe(rows[3]);
  });

  it("finds the row at the same place when the rows were re-created", () => {
    const rows = makeList(["a", "b", "c"]);
    rows[0].focus();
    const focus = captureDeleteFocus(list, testIds("a"))!;
    rows.forEach((row) => row.remove());
    const fresh = [addRow("b"), addRow("c")];
    expect(focus.after()).toBe(fresh[0]);
  });
});

describe("followDeleteFocus", () => {
  it("puts focus on the next row once the deleted row is gone", () => {
    const rows = makeList(["a", "b", "c"]);
    rows[1].focus();
    const focus = captureDeleteFocus(list, testIds("b"))!;
    followDeleteFocus(focus);
    rows[1].remove();
    vi.advanceTimersByTime(100);
    expect(document.activeElement).toBe(rows[2]);
  });

  it("after Undo from the toast, focuses the restored row", () => {
    const rows = makeList(["a", "b", "c"]);
    rows[1].focus();
    const focus = captureDeleteFocus(list, testIds("b"))!;
    followDeleteFocus(focus);
    rows[1].remove();
    vi.advanceTimersByTime(100);
    // The user presses Undo on the toast, which then closes.
    const toaster = document.createElement("section");
    toaster.setAttribute("data-sonner-toaster", "");
    const undo = document.createElement("button");
    toaster.appendChild(undo);
    document.body.appendChild(toaster);
    undo.focus();
    const restored = addRow("b", rows[2]);
    vi.advanceTimersByTime(100);
    expect(document.activeElement).toBe(restored);
    toaster.remove();
  });

  it("after Undo, focuses the restored row while focus is still where the delete put it", () => {
    const rows = makeList(["a", "b", "c"]);
    rows[1].focus();
    const focus = captureDeleteFocus(list, testIds("b"))!;
    followDeleteFocus(focus);
    rows[1].remove();
    vi.advanceTimersByTime(100);
    expect(document.activeElement).toBe(rows[2]);
    const restored = addRow("b", rows[2]);
    vi.advanceTimersByTime(100);
    expect(document.activeElement).toBe(restored);
  });

  it("an Undo that comes back at once (before any poll) still focuses the restored row", () => {
    const rows = makeList(["a", "b", "c"]);
    rows[1].focus();
    const focus = captureDeleteFocus(list, testIds("b"))!;
    followDeleteFocus(focus);
    rows[1].remove();
    const restored = addRow("b", rows[2]);
    vi.advanceTimersByTime(200);
    expect(document.activeElement).toBe(restored);
  });

  it("focuses the row the user was on, of a bulk Undo", () => {
    const rows = makeList(["a", "b", "c", "d"]);
    rows[2].focus();
    const focus = captureDeleteFocus(list, testIds("b", "c"))!;
    followDeleteFocus(focus);
    rows[1].remove();
    rows[2].remove();
    vi.advanceTimersByTime(100);
    const restoredB = addRow("b", rows[3]);
    const restoredC = addRow("c", rows[3]);
    vi.advanceTimersByTime(100);
    expect(document.activeElement).toBe(restoredC);
    expect(restoredB).not.toBe(document.activeElement);
  });

  it("never takes focus back from something the user moved to", () => {
    const rows = makeList(["a", "b", "c"]);
    rows[1].focus();
    const focus = captureDeleteFocus(list, testIds("b"))!;
    followDeleteFocus(focus);
    rows[1].remove();
    vi.advanceTimersByTime(100);
    rows[0].focus();
    addRow("b", rows[2]);
    vi.advanceTimersByTime(100);
    expect(document.activeElement).toBe(rows[0]);
  });

  it("stops watching once the Undo window has passed", () => {
    const rows = makeList(["a", "b", "c"]);
    rows[1].focus();
    const focus = captureDeleteFocus(list, testIds("b"))!;
    followDeleteFocus(focus);
    rows[1].remove();
    vi.advanceTimersByTime(100);
    rows[2].blur();
    vi.advanceTimersByTime(20_000);
    addRow("b", rows[2]);
    vi.advanceTimersByTime(200);
    expect(document.activeElement).toBe(document.body);
  });

  it("does nothing on Undo when the rows were never removed", () => {
    const rows = makeList(["a", "b", "c"]);
    rows[1].focus();
    const focus = captureDeleteFocus(list, testIds("b"))!;
    followDeleteFocus(focus);
    rows[0].focus();
    vi.advanceTimersByTime(500);
    expect(document.activeElement).toBe(rows[0]);
    expect(byId("b")).toBe(rows[1]);
  });
});

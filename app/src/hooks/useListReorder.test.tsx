import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndContext } from "@dnd-kit/core";
import {
  applyReorderMove,
  dropReorderMove,
  dropTargetClassName,
  neighbourReorderMove,
  reorderAnnouncement,
  reorderKeyShortcuts,
  reorderRowClassName,
  reorderShortcutDelta,
  reorderShortcutHint,
  useReorderRow,
  withReorderProps,
  type ReorderRow,
} from "./useListReorder";

const ids = (...list: string[]) => list.map((id) => ({ id }));
const key = (
  k: string,
  mods: Partial<Record<"ctrl" | "meta" | "shift" | "alt", boolean>> = {}
) => ({
  key: k,
  ctrlKey: !!mods.ctrl,
  metaKey: !!mods.meta,
  shiftKey: !!mods.shift,
  altKey: !!mods.alt,
});

describe("the shared reorder moves (#7906)", () => {
  it("puts the dragged item in the drop target's place", () => {
    expect(dropReorderMove(ids("a", "b", "c"), "a", "c")).toEqual({ oldIndex: 0, newIndex: 2 });
    expect(dropReorderMove(ids("a", "b", "c"), "c", "a")).toEqual({ oldIndex: 2, newIndex: 0 });
  });

  it("does nothing for the item itself or an unknown id", () => {
    expect(dropReorderMove(ids("a", "b"), "a", "a")).toBeNull();
    expect(dropReorderMove(ids("a", "b"), "a", "x")).toBeNull();
    expect(dropReorderMove(ids("a", "b"), "x", "a")).toBeNull();
  });

  it("swaps with the neighbour the user sees, as indices into the full order", () => {
    // "b" is hidden by a search: "c" moves up past it onto "a"'s place.
    const all = ids("a", "b", "c");
    const visible = ids("a", "c");
    expect(neighbourReorderMove("c", -1, visible, all)).toEqual({ oldIndex: 2, newIndex: 0 });
    expect(neighbourReorderMove("a", 1, visible, all)).toEqual({ oldIndex: 0, newIndex: 2 });
  });

  it("does not move the first row up or the last row down", () => {
    const all = ids("a", "b");
    expect(neighbourReorderMove("a", -1, all, all)).toBeNull();
    expect(neighbourReorderMove("b", 1, all, all)).toBeNull();
    expect(neighbourReorderMove("x", 1, all, all)).toBeNull();
  });

  it("applies a move without touching the input", () => {
    const list = ["a", "b", "c"];
    expect(applyReorderMove(list, { oldIndex: 0, newIndex: 2 })).toEqual(["b", "c", "a"]);
    expect(list).toEqual(["a", "b", "c"]);
    expect(applyReorderMove(list, { oldIndex: 5, newIndex: 0 })).toEqual(list);
  });
});

describe("the shared reorder keys (#7906)", () => {
  it("is Ctrl/Cmd+Shift+ArrowUp/Down, never with Alt", () => {
    expect(reorderShortcutDelta(key("ArrowUp", { ctrl: true, shift: true }))).toBe(-1);
    expect(reorderShortcutDelta(key("ArrowDown", { meta: true, shift: true }))).toBe(1);
    expect(reorderShortcutDelta(key("ArrowDown", { shift: true }))).toBeNull();
    expect(reorderShortcutDelta(key("ArrowDown", { ctrl: true }))).toBeNull();
    expect(reorderShortcutDelta(key("ArrowDown", { ctrl: true, shift: true, alt: true }))).toBe(
      null
    );
    expect(reorderShortcutDelta(key("ArrowLeft", { ctrl: true, shift: true }))).toBeNull();
  });

  it("names the keys per platform", () => {
    expect(reorderShortcutHint("Up", false)).toBe("Ctrl+Shift+↑");
    expect(reorderShortcutHint("Down", true)).toBe("⌘⇧↓");
    expect(reorderKeyShortcuts(false)).toBe("Control+Shift+ArrowUp Control+Shift+ArrowDown");
    expect(reorderKeyShortcuts(true)).toBe("Meta+Shift+ArrowUp Meta+Shift+ArrowDown");
  });

  it("says where the row went", () => {
    expect(reorderAnnouncement("Deploy", 2, 5)).toBe("Moved Deploy to position 2 of 5");
  });
});

describe("the shared reorder look (#7906)", () => {
  it("is the ui-row reorder modifiers", () => {
    expect(reorderRowClassName({})).toBe("");
    expect(reorderRowClassName({ dragging: true })).toBe("ui-row--dragging");
    expect(reorderRowClassName({ reorderOver: true })).toBe("ui-row--reorder-over");
  });

  it("gives every move-into drop target the ui-row drop modifiers (#7993)", () => {
    expect(dropTargetClassName({})).toBe("");
    expect(dropTargetClassName({ over: true })).toBe("ui-row--drop-over");
    expect(dropTargetClassName({ refused: true })).toBe("ui-row--drop-refused");
    // A refused target never also looks like it would take the drop.
    expect(dropTargetClassName({ over: true, refused: true })).toBe("ui-row--drop-refused");
  });
});

describe("withReorderProps", () => {
  const row = (onPointerDown: () => void): ReorderRow => ({
    setNodeRef: () => {},
    attributes: {
      role: "button",
      tabIndex: 0,
      "aria-roledescription": "draggable",
      "aria-describedby": "dnd",
      "aria-disabled": false,
      "aria-pressed": undefined,
    },
    listeners: { onPointerDown },
    dragging: false,
    reorderOver: false,
    className: "",
  });

  it("keeps the row's own role and tab stop and calls both pointer handlers", () => {
    const drag = vi.fn();
    const own = vi.fn();
    const merged = withReorderProps(row(drag), { onPointerDown: own, title: "x" }) as Record<
      string,
      unknown
    >;
    expect(merged.role).toBeUndefined();
    expect(merged.tabIndex).toBeUndefined();
    expect(merged["aria-roledescription"]).toBe("draggable");
    expect(merged.title).toBe("x");
    (merged.onPointerDown as () => void)();
    expect(drag).toHaveBeenCalledTimes(1);
    expect(own).toHaveBeenCalledTimes(1);
  });

  it("returns the props as they are without a reorder row", () => {
    const props = { title: "x" };
    expect(withReorderProps(undefined, props)).toBe(props);
  });
});

describe("useReorderRow", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function Row({ id }: { id: string }) {
    const reorder = useReorderRow({ id, type: "thing" });
    return (
      <div
        ref={reorder.setNodeRef}
        data-testid={id}
        className={reorder.className}
        {...withReorderProps(reorder, {})}
      />
    );
  }

  it("makes a row draggable, idle without the reorder look", () => {
    act(() =>
      root.render(
        <DndContext>
          <Row id="a" />
        </DndContext>
      )
    );
    const row = container.querySelector('[data-testid="a"]') as HTMLElement;
    // Draggable, yet it keeps its own role: no "draggable" role description (#8589).
    expect(row.getAttribute("aria-describedby")).toMatch(/^DndDescribedBy-/);
    expect(row.getAttribute("aria-roledescription")).toBeNull();
    expect(row.className).toBe("");
  });
});

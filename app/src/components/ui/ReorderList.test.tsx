/**
 * The drop of the shared reorder list (#7906): dropping a row on a sibling
 * puts it in the sibling's place in the full stored order, and a screen reader
 * hears where it went. dnd-kit's pointer drag cannot run in jsdom, so its
 * DndContext is replaced by one that hands the drag-end handler to the test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

type DragEnd = (event: {
  active: { id: string; data: { current: Record<string, unknown> } };
  over: { id: string; data: { current: Record<string, unknown> } } | null;
}) => void;
const captured = vi.hoisted(() => ({
  onDragEnd: null as DragEnd | null,
  accessibility: null as { container?: Element } | null,
}));
vi.mock("@dnd-kit/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dnd-kit/core")>()),
  DndContext: (props: {
    onDragEnd: DragEnd;
    accessibility?: { container?: Element };
    children: ReactNode;
  }) => {
    captured.onDragEnd = props.onDragEnd;
    captured.accessibility = props.accessibility ?? null;
    return <>{props.children}</>;
  },
}));
const announce = vi.hoisted(() => vi.fn());
vi.mock("@/services/announcer", () => ({ announce }));

import { ReorderList } from "./ReorderList";

const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
const drag = (activeId: string, overId: string | null, type = "thing", overType = type) =>
  captured.onDragEnd!({
    active: { id: activeId, data: { current: { type } } },
    over: overId ? { id: overId, data: { current: { type: overType } } } : null,
  });

let container: HTMLDivElement;
let root: Root;
const onReorder = vi.fn();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  onReorder.mockClear();
  announce.mockClear();
  act(() =>
    root.render(
      <ReorderList type="thing" items={items} onReorder={onReorder} nameOf={(id) => `Item ${id}`}>
        <div />
      </ReorderList>
    )
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("ReorderList (#7906)", () => {
  it("moves the dropped row into the target's place and says where", () => {
    drag("a", "c");
    expect(onReorder).toHaveBeenCalledWith({ oldIndex: 0, newIndex: 2 });
    expect(announce).toHaveBeenCalledWith("Moved Item a to position 3 of 3");
  });

  it("ignores a drop outside, on itself, or of another list's row", () => {
    drag("a", null);
    drag("a", "a");
    drag("a", "c", "other");
    drag("a", "c", "thing", "other");
    expect(onReorder).not.toHaveBeenCalled();
  });

  it("keeps dnd-kit's screen-reader text out of the list (a tree)", () => {
    expect(captured.accessibility?.container).toBe(document.body);
  });
});

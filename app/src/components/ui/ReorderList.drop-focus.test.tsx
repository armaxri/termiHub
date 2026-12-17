/**
 * Focus after a drop in the shared reorder list (#7991): every list built on
 * `ReorderList` (Automations with their folders, Workspaces, Schedules) keeps
 * focus in the list when a drop hides the focused row — on the folder row it
 * was dropped on — and on the row itself when it still shows. dnd-kit's
 * pointer drag cannot run in jsdom, so the real DndContext is wrapped to hand
 * its drag handlers to the test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useDroppable, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";

const captured = vi.hoisted(() => ({
  onDragStart: null as ((event: DragStartEvent) => void) | null,
  onDragEnd: null as ((event: DragEndEvent) => void) | null,
}));
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dnd-kit/core")>();
  return {
    ...real,
    DndContext: (props: React.ComponentProps<typeof real.DndContext>) => {
      captured.onDragStart = props.onDragStart ?? null;
      captured.onDragEnd = props.onDragEnd ?? null;
      return React.createElement(real.DndContext, props);
    },
  };
});
vi.mock("@/services/announcer", () => ({ announce: vi.fn() }));

import { ReorderList } from "./ReorderList";
import { useReorderRow } from "@/hooks/useListReorder";

interface Item {
  id: string;
  folderId: string | null;
}

function Row({ item }: { item: Item }) {
  const row = useReorderRow({ id: item.id, type: "thing" });
  return (
    <button ref={row.setNodeRef} data-testid={`row-${item.id}`} {...row.listeners}>
      {item.id}
    </button>
  );
}

function FolderRow({ id }: { id: string }) {
  const { setNodeRef } = useDroppable({ id: `folder:${id}`, data: { type: "thing-folder" } });
  return (
    <button ref={setNodeRef} data-testid={`folder-${id}`}>
      {id}
    </button>
  );
}

/** A list with one folder: closed folders hide their rows. */
function List({ folderOpen }: { folderOpen: boolean }) {
  const [items, setItems] = useState<Item[]>([
    { id: "a", folderId: null },
    { id: "b", folderId: null },
  ]);
  const onDrop = (event: DragEndEvent) => {
    if (event.over?.data.current?.type !== "thing-folder") return;
    setItems((all) => all.map((i) => (i.id === event.active.id ? { ...i, folderId: "f" } : i)));
  };
  const top = items.filter((i) => i.folderId === null);
  const inFolder = items.filter((i) => i.folderId === "f");
  return (
    <ReorderList type="thing" items={items} onReorder={() => {}} nameOf={(id) => id}>
      <DropSpy onDrop={onDrop} />
      <FolderRow id="f" />
      <div data-testid="folder-children">
        {folderOpen && inFolder.map((i) => <Row key={i.id} item={i} />)}
      </div>
      {top.map((i) => (
        <Row key={i.id} item={i} />
      ))}
    </ReorderList>
  );
}

/** Applies the folder move after ReorderList's own drag-end handling. */
const dropSpy = vi.hoisted(() => ({ onDrop: null as ((event: DragEndEvent) => void) | null }));
function DropSpy({ onDrop }: { onDrop: (event: DragEndEvent) => void }) {
  dropSpy.onDrop = onDrop;
  return null;
}

let container: HTMLDivElement;
let root: Root;
const q = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function mount(folderOpen: boolean) {
  act(() => root.render(<List folderOpen={folderOpen} />));
}

async function dropOnFolder(id: string) {
  const data = { current: { type: "thing" } };
  act(() => captured.onDragStart!({ active: { id, data } } as unknown as DragStartEvent));
  const event = {
    active: { id, data },
    over: { id: "folder:f", data: { current: { type: "thing-folder" } } },
  } as unknown as DragEndEvent;
  await act(async () => {
    captured.onDragEnd!(event);
    dropSpy.onDrop!(event);
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("ReorderList — focus after a drop (#7991)", () => {
  it("focuses the closed folder a focused row was dropped into", async () => {
    mount(false);
    act(() => q("row-a")!.focus());

    await dropOnFolder("a");

    expect(q("row-a")).toBeNull();
    expect(document.activeElement).toBe(q("folder-f"));
  });

  it("keeps focus on the moved row when the folder is open", async () => {
    mount(true);
    act(() => q("row-a")!.focus());

    await dropOnFolder("a");

    const moved = q("folder-children")!.querySelector('[data-testid="row-a"]');
    expect(moved).not.toBeNull();
    expect(document.activeElement).toBe(moved);
  });

  it("does not move focus the user already moved elsewhere", async () => {
    mount(false);
    act(() => q("row-a")!.focus());
    act(() =>
      captured.onDragStart!({
        active: { id: "a", data: { current: { type: "thing" } } },
      } as unknown as DragStartEvent)
    );
    act(() => q("row-b")!.focus());
    const event = {
      active: { id: "a", data: { current: { type: "thing" } } },
      over: { id: "folder:f", data: { current: { type: "thing-folder" } } },
    } as unknown as DragEndEvent;
    await act(async () => {
      captured.onDragEnd!(event);
      dropSpy.onDrop!(event);
    });

    expect(document.activeElement).toBe(q("row-b"));
  });
});

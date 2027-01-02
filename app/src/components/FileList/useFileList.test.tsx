/**
 * The one file list (#7911): keys, selection (Shift / Ctrl+Cmd), F2 inline
 * rename and drag payloads, as the File browser and the Transfer panes both
 * get them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndContext } from "@dnd-kit/core";
import type { FileEntry } from "@/types/connection";
import { TooltipProvider } from "@/components/ui";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { installResizeObserverMock } from "@/test/resizeObserver";
import { FileDragSourceProvider } from "./fileListDnd";
import { FileListRow } from "./FileListRow";
import { FileRenameSlot } from "./FileRenameSlot";
import { useFileList, type FileListOptions } from "./useFileList";

setupVirtualListSizing({ listClass: "test-list", innerClass: "file-list__inner", height: 280 });

function entry(name: string, isDirectory = false): FileEntry {
  return { name, path: `/home/${name}`, isDirectory, size: 1, modified: "" } as FileEntry;
}

const ENTRIES = ["docs", "a.txt", "b.txt", "bin", "c.md", "d.md"].map((n) =>
  entry(n, n === "docs")
);

let container: HTMLDivElement;
let root: Root;
let options: Pick<FileListOptions, "onActivate" | "onNavigateUp" | "onRename" | "onKey">;
let lastDrag: FileEntry[] = [];

function List() {
  const list = useFileList({ entries: ENTRIES, ...options });
  const slot = list.renamingSlot;
  return (
    <div
      ref={list.listRef}
      className="test-list"
      onKeyDown={list.onKeyDown}
      onClick={list.onEmptyClick}
      data-testid="list"
    >
      <div
        className="file-list__inner"
        role="listbox"
        aria-multiselectable="true"
        style={{ height: list.virtualizer.getTotalSize() }}
      >
        {list.virtualizer.getVirtualItems().map((row) => {
          const e = ENTRIES[row.index];
          if (list.rename.renamingId === list.keyOf(e)) return null;
          lastDrag = list.dragEntriesOf(e);
          return (
            <FileListRow
              key={row.key}
              entry={e}
              top={row.start}
              selected={list.selection.selectedIds.has(e.path)}
              current={row.index === list.activeIndex}
              rowRef={list.getRowRef(row.index)}
              testId={`row-${e.name}`}
              onClick={(ev) => list.onRowClick(row.index, ev)}
              onContextMenu={() => list.onRowContextMenu(row.index)}
              onDoubleClick={() => options.onActivate(e)}
              dragEntries={list.dragEntriesOf(e)}
              menuItems={null}
              menuLabel="More"
              menuTestId={`menu-${e.name}`}
            >
              {e.name}
            </FileListRow>
          );
        })}
      </div>
      {slot && (
        <FileRenameSlot
          entry={slot.entry}
          top={slot.top}
          field={list.rename.fieldFor(list.keyOf(slot.entry), slot.entry.name)!}
          slotRef={slot.slotRef}
          icon={null}
          testId="rename-input"
          hintTestId="rename-hint"
        />
      )}
    </div>
  );
}

async function render() {
  await act(async () =>
    root.render(
      <TooltipProvider>
        <DndContext>
          <FileDragSourceProvider judge={() => "valid"}>
            <List />
          </FileDragSourceProvider>
        </DndContext>
      </TooltipProvider>
    )
  );
}

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const selected = () =>
  [...document.querySelectorAll<HTMLElement>('[role="option"][aria-selected="true"]')].map((r) =>
    r.dataset.testid!.replace("row-", "")
  );
const cursor = () =>
  document.querySelector<HTMLElement>('[role="option"][tabindex="0"]')?.dataset.testid;

async function press(key: string, init: KeyboardEventInit = {}) {
  const target = (document.activeElement as HTMLElement) ?? q("list");
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
  });
}

async function click(id: string, init: MouseEventInit = {}) {
  await act(async () => {
    q(id)!.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  });
}

beforeEach(() => {
  options = {
    onActivate: vi.fn(),
    onNavigateUp: vi.fn(),
    onRename: vi.fn(),
  };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("the one file list: keys (#7911)", () => {
  it("moves focus and the selection with the arrows, PageDown and Home/End", async () => {
    await render();
    q("row-docs")!.focus();
    await press("ArrowDown");
    expect(document.activeElement).toBe(q("row-a.txt"));
    expect(selected()).toEqual(["a.txt"]);
    await press("PageDown");
    expect(cursor()).toBe("row-d.md");
    await press("Home");
    expect(selected()).toEqual(["docs"]);
    await press("End");
    expect(selected()).toEqual(["d.md"]);
  });

  it("extends with Shift, moves the cursor only with Ctrl/Cmd and toggles with Space", async () => {
    await render();
    await click("row-a.txt");
    await press("ArrowDown", { shiftKey: true });
    await press("ArrowDown", { shiftKey: true });
    expect(selected()).toEqual(["a.txt", "b.txt", "bin"]);
    await press("ArrowDown", { metaKey: true });
    expect(cursor()).toBe("row-c.md");
    expect(selected()).toEqual(["a.txt", "b.txt", "bin"]);
    await press(" ");
    expect(selected()).toEqual(["a.txt", "b.txt", "bin", "c.md"]);
    await press(" ");
    expect(selected()).toEqual(["a.txt", "b.txt", "bin"]);
  });

  it("selects all with Ctrl/Cmd+A and clears with Escape", async () => {
    await render();
    q("row-docs")!.focus();
    await press("a", { ctrlKey: true });
    expect(selected()).toHaveLength(ENTRIES.length);
    await press("Escape");
    expect(selected()).toEqual([]);
  });

  it("opens with Enter, goes up with Backspace and jumps to a typed name", async () => {
    await render();
    q("row-docs")!.focus();
    await press("Enter");
    expect(options.onActivate).toHaveBeenCalledWith(ENTRIES[0]);
    await press("Backspace");
    expect(options.onNavigateUp).toHaveBeenCalled();
    await press("b");
    await press("i");
    expect(cursor()).toBe("row-bin");
    expect(selected()).toEqual(["bin"]);
  });

  it("tries the surface's own keys first", async () => {
    const onKey = vi.fn((e: React.KeyboardEvent) => e.key === "F5");
    options.onKey = onKey;
    await render();
    await click("row-b.txt");
    await press("F5");
    expect(onKey).toHaveBeenCalledWith(
      expect.objectContaining({ key: "F5" }),
      expect.objectContaining({ cursor: ENTRIES[2], targets: [ENTRIES[2]] })
    );
  });
});

describe("the one file list: mouse selection (#7911)", () => {
  it("selects one row on a click, a range on Shift+click and toggles on Ctrl/Cmd+click", async () => {
    await render();
    await click("row-a.txt");
    expect(selected()).toEqual(["a.txt"]);
    expect(document.activeElement).toBe(q("row-a.txt"));
    await click("row-bin", { shiftKey: true });
    expect(selected()).toEqual(["a.txt", "b.txt", "bin"]);
    await click("row-b.txt", { metaKey: true });
    expect(selected()).toEqual(["a.txt", "bin"]);
    await click("row-d.md", { ctrlKey: true });
    expect(selected()).toEqual(["a.txt", "bin", "d.md"]);
  });

  it("selects a right-clicked row unless it is already selected", async () => {
    await render();
    await click("row-a.txt");
    await click("row-b.txt", { shiftKey: true });
    await act(async () => {
      q("row-a.txt")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    expect(selected()).toEqual(["a.txt", "b.txt"]);
    await act(async () => {
      q("row-bin")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    expect(selected()).toEqual(["bin"]);
  });

  it("clears the selection on a click on empty space", async () => {
    await render();
    await click("row-a.txt");
    await click("list");
    expect(selected()).toEqual([]);
  });
});

describe("the one file list: drag (#7911)", () => {
  it("drags the whole multi-selection from a selected row and one row otherwise", async () => {
    await render();
    await click("row-a.txt");
    await click("row-b.txt", { shiftKey: true });
    // The last rendered row (d.md) is not selected: it drags alone.
    expect(lastDrag.map((e) => e.name)).toEqual(["d.md"]);
    await click("row-d.md", { metaKey: true });
    expect(lastDrag.map((e) => e.name)).toEqual(["a.txt", "b.txt", "d.md"]);
  });

  it("marks a row the shared way while it is selected", async () => {
    await render();
    await click("row-a.txt");
    const row = q("row-a.txt")!.closest(".file-list__row")!;
    expect(row.classList.contains("ui-row--selected")).toBe(true);
  });
});

describe("the one file list: F2 rename (#7911)", () => {
  it("renames inline with the base name selected and saves on Enter", async () => {
    await render();
    await click("row-a.txt");
    await press("F2");
    const input = q("rename-input") as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("a.txt");
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 1]);
    // The row's option is not in the listbox while it is renamed (#4637).
    expect(q("row-a.txt")).toBeNull();
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(input, "z.txt");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(options.onRename).toHaveBeenCalledWith(ENTRIES[1], "z.txt");
    expect(document.activeElement).toBe(q("row-a.txt"));
  });

  it("cancels on Escape, keeps the selection and puts focus back on the row", async () => {
    await render();
    await click("row-a.txt");
    await press("F2");
    await act(async () => {
      q("rename-input")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    });
    expect(q("rename-input")).toBeNull();
    expect(options.onRename).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(q("row-a.txt"));
    expect(selected()).toEqual(["a.txt"]);
  });

  // #10208: the field and its error line are taller than a row; the rows below
  // move down to make room instead of lying under them.
  it("grows the renamed row's slot to the field's height and pushes the rows below", async () => {
    const ro = installResizeObserverMock();
    try {
      await render();
      const topOf = (id: string) =>
        q(id)!.closest<HTMLElement>(".file-list__slot")!.style.transform;
      expect(topOf("row-b.txt")).toBe("translateY(56px)");
      await click("row-a.txt");
      await press("F2");
      const slot = q("rename-input")!.closest<HTMLElement>(".file-list__rename")!;
      // The field with an error line under it.
      slot.getBoundingClientRect = () => ({ height: 50 }) as DOMRect;
      ro.resize(300);
      expect(topOf("row-b.txt")).toBe("translateY(78px)");
      expect(topOf("row-c.md")).toBe("translateY(134px)");
      // Rows above the renamed one stay where they were.
      expect(topOf("row-docs")).toBe("translateY(0px)");
      // Leaving the field gives the row its own height back.
      await act(async () => {
        q("rename-input")!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
        );
      });
      expect(topOf("row-b.txt")).toBe("translateY(56px)");
    } finally {
      ro.restore();
    }
  });
});

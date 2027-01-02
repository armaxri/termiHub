/**
 * The entry you just named becomes the selected, focused row, scrolled into
 * view (#8931): after a create and after a rename, in a long sorted folder,
 * once the listing has it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndContext } from "@dnd-kit/core";
import type { FileEntry } from "@/types/connection";
import { TooltipProvider } from "@/components/ui";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { FileDragSourceProvider } from "./fileListDnd";
import { FileListRow } from "./FileListRow";
import { FileRenameSlot } from "./FileRenameSlot";
import { FileNewEntrySlot } from "./FileNewEntrySlot";
import { useFileList } from "./useFileList";

setupVirtualListSizing({ listClass: "test-list", innerClass: "file-list__inner", height: 280 });

function entry(name: string, isDirectory = false): FileEntry {
  return { name, path: `/home/${name}`, isDirectory, size: 1, modified: "" } as FileEntry;
}

/** Folders first, then by name: the File browser's default order. */
function sorted(entries: FileEntry[]): FileEntry[] {
  return [...entries].sort((a, b) =>
    a.isDirectory !== b.isDirectory ? (a.isDirectory ? -1 : 1) : a.name.localeCompare(b.name)
  );
}

/** 300 log files, plus `aaa.log` at the top. */
function longFolder(): FileEntry[] {
  return sorted([
    entry("aaa.log"),
    ...Array.from({ length: 300 }, (_, i) => entry(`service-${String(i).padStart(3, "0")}.log`)),
  ]);
}

let container: HTMLDivElement;
let root: Root;
/** How the harness's backend answers a rename: apply it or refuse it. */
let renameSucceeds: boolean;
let setListing: (entries: FileEntry[]) => void;

function List({ initial }: { initial: FileEntry[] }) {
  const [entries, setEntries] = useState(initial);
  setListing = setEntries;
  const [creating, setCreating] = useState(false);
  const list = useFileList({
    entries,
    onActivate: vi.fn(),
    onNavigateUp: vi.fn(),
    // Like the surfaces: the rename settles, then the folder is listed again.
    onRename: async (target, name) => {
      await Promise.resolve();
      if (!renameSucceeds) return;
      setEntries((prev) =>
        sorted(prev.map((e) => (e === target ? entry(name, target.isDirectory) : e)))
      );
    },
  });
  const slot = list.renamingSlot;
  return (
    <>
      <button type="button" data-testid="new-folder" onClick={() => setCreating(true)}>
        New folder
      </button>
      <div
        ref={list.listRef}
        className="test-list"
        onKeyDown={list.onKeyDown}
        onClick={list.onEmptyClick}
        data-testid="list"
      >
        {creating && (
          <FileNewEntrySlot
            kind="folder"
            icon={null}
            validate={() => null}
            onCreate={async (name) => {
              await Promise.resolve();
              setEntries((prev) => sorted([...prev, entry(name, true)]));
              return null;
            }}
            onClose={() => setCreating(false)}
            onCreated={list.reveal}
            testId="new-input"
          />
        )}
        <div
          className="file-list__inner"
          role="listbox"
          aria-multiselectable="true"
          style={{ height: list.virtualizer.getTotalSize() }}
        >
          {list.virtualizer.getVirtualItems().map((row) => {
            const e = entries[row.index];
            if (!e || list.rename.renamingId === list.keyOf(e)) return null;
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
                onDoubleClick={() => {}}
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
            slotRef={slot.slotRef}
            field={list.rename.fieldFor(list.keyOf(slot.entry), slot.entry.name)!}
            icon={null}
            testId="rename-input"
            hintTestId="rename-hint"
          />
        )}
      </div>
    </>
  );
}

async function render(initial: FileEntry[]) {
  await act(async () =>
    root.render(
      <TooltipProvider>
        <DndContext>
          <FileDragSourceProvider judge={() => "valid"}>
            <List initial={initial} />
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
const focusedRow = () => (document.activeElement as HTMLElement | null)?.dataset.testid;

async function click(id: string) {
  await act(async () => {
    q(id)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

async function press(key: string) {
  const target = (document.activeElement as HTMLElement) ?? q("list");
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

async function typeAndEnter(id: string, value: string) {
  const input = q(id) as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

/** Rename row `from` to `to` with F2 and Enter. */
async function rename(from: string, to: string) {
  await click(`row-${from}`);
  await press("F2");
  await typeAndEnter("rename-input", to);
}

beforeEach(() => {
  renameSucceeds = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("the one file list reveals a named entry (#8931)", () => {
  it("selects, focuses and scrolls to a new folder in a long folder", async () => {
    // Folders sort first: 300 of them put the new one far below the window.
    const folders = Array.from({ length: 300 }, (_, i) =>
      entry(`dir-${String(i).padStart(3, "0")}`, true)
    );
    await render(sorted(folders));
    expect(q("row-zz-new")).toBeNull();
    await click("new-folder");
    await typeAndEnter("new-input", "zz-new");
    expect(q("new-input")).toBeNull();
    // Mounted means inside the virtual window.
    expect(q("row-zz-new")).not.toBeNull();
    expect(selected()).toEqual(["zz-new"]);
    expect(focusedRow()).toBe("row-zz-new");
    expect(q("row-zz-new")!.getAttribute("tabindex")).toBe("0");
  });

  it("keeps focus on a renamed entry at its new sorted place", async () => {
    await render(longFolder());
    await rename("aaa.log", "zzz.log");
    expect(q("row-aaa.log")).toBeNull();
    expect(q("row-zzz.log")).not.toBeNull();
    expect(selected()).toEqual(["zzz.log"]);
    expect(focusedRow()).toBe("row-zzz.log");
    // The next F2 renames the renamed entry, not the row now in its old slot.
    await press("F2");
    expect((q("rename-input") as HTMLInputElement).value).toBe("zzz.log");
  });

  it("keeps focus on the original row when the rename fails", async () => {
    renameSucceeds = false;
    // The refused name is taken: that other entry must not be taken for it.
    await render(sorted([...longFolder(), entry("zzz.log")]));
    await rename("aaa.log", "zzz.log");
    expect(focusedRow()).toBe("row-aaa.log");
    expect(selected()).toEqual(["aaa.log"]);
    // A later listing that still holds both changes nothing.
    await act(async () => setListing(sorted([...longFolder(), entry("zzz.log")])));
    expect(focusedRow()).toBe("row-aaa.log");
    expect(selected()).toEqual(["aaa.log"]);
  });
});

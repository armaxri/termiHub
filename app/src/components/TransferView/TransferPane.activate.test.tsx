/**
 * #9598: a transfer pane's file activation and its row menu's "Copy to <other
 * pane>". Enter or a double-click on a file opens it as the sidebar File
 * browser does, and the row menu is the sidebar's own, led by the view's copy.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import { DndContext } from "@dnd-kit/core";
import type { FileEntry } from "@/types/connection";

vi.mock("@/components/Sidebar/FileBookmarksMenu", () => ({
  FileBookmarksSubmenu: () => null,
  FileBookmarksManageDialog: () => null,
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("@/utils/showFileInFolder", () => ({ showFileInFolder: vi.fn(() => Promise.resolve()) }));

import { TooltipProvider } from "@/components/ui";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { showFileInFolder } from "@/utils/showFileInFolder";
import { TransferPane } from "./TransferPane";
import type { CopyBlocker } from "./TransferCopyButton";
import type { PaneListing } from "./usePaneListing";

setupVirtualListSizing({
  listClass: "transfer-pane__list",
  innerClass: "transfer-pane__list-inner",
  height: 280,
});

function entry(name: string, isDirectory = false): FileEntry {
  return {
    name,
    path: `/home/${name}`,
    isDirectory,
    size: 1,
    modified: "",
    permissions: null,
  } as FileEntry;
}

const ENTRIES = [entry("docs", true), entry("notes.txt"), entry("photo.png"), entry("todo.md")];

function makeListing(): PaneListing {
  return {
    path: "/home",
    entries: ENTRIES,
    loading: false,
    error: null,
    navigate: vi.fn(() => Promise.resolve()),
    refresh: vi.fn(() => Promise.resolve()),
    retry: vi.fn(() => Promise.resolve()),
    dismissError: vi.fn(),
    up: vi.fn(() => Promise.resolve()),
    backTarget: null,
    forwardTarget: null,
    back: vi.fn(() => Promise.resolve()),
    forward: vi.fn(() => Promise.resolve()),
    ops: {
      list: vi.fn(() => Promise.resolve([])),
      mkdir: vi.fn(() => Promise.resolve()),
      rename: vi.fn(() => Promise.resolve()),
      remove: vi.fn(() => Promise.resolve()),
    },
  };
}

let container: HTMLDivElement;
let root: Root;
let listing: PaneListing;
let onCopy: ReturnType<typeof vi.fn<(entries: FileEntry[]) => void>>;
let onOpenFile: ReturnType<typeof vi.fn<(entry: FileEntry) => void>>;
let side: "local" | "remote";
let blocker: CopyBlocker;

function Harness() {
  const [, setSelected] = useState<ReadonlySet<string>>(new Set());
  return (
    <TooltipProvider>
      <DndContext>
        <TransferPane
          side={side}
          title={side === "local" ? "Local" : "web-01"}
          listing={listing}
          onSelectionChange={setSelected}
          onCopy={onCopy}
          otherTitle={side === "local" ? "web-01" : "Local"}
          onOpenFile={onOpenFile}
          copyBlocker={blocker}
          bookmarkScope={null}
        />
      </DndContext>
    </TooltipProvider>
  );
}

async function render() {
  listing = makeListing();
  await act(async () => root.render(<Harness />));
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const row = (name: string) => q(`transfer-pane-${side}-row-${name}`)!;

async function mouse(el: HTMLElement, type: string, init: MouseEventInit = {}) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
  });
}

async function key(k: string) {
  const list = q(`transfer-pane-${side}-list`)!;
  await act(async () => {
    list.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  });
}

async function openMenu(name: string) {
  await mouse(row(name), "contextmenu", { clientX: 5, clientY: 5 });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  onCopy = vi.fn<(entries: FileEntry[]) => void>();
  onOpenFile = vi.fn<(entry: FileEntry) => void>();
  side = "local";
  blocker = { kind: "none" };
  vi.mocked(showFileInFolder).mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("file activation (#9598)", () => {
  it("opens a file in the editor on Enter", async () => {
    await render();
    await mouse(row("notes.txt"), "click");
    await key("Enter");
    expect(onOpenFile).toHaveBeenCalledWith(expect.objectContaining({ name: "notes.txt" }));
    expect(listing.navigate).not.toHaveBeenCalled();
  });

  it("opens a file in the editor on a double-click, in the remote pane too", async () => {
    side = "remote";
    await render();
    await mouse(row("todo.md"), "dblclick");
    expect(onOpenFile).toHaveBeenCalledWith(expect.objectContaining({ name: "todo.md" }));
  });

  it("still opens a folder in the pane", async () => {
    await render();
    await mouse(row("docs"), "dblclick");
    expect(listing.navigate).toHaveBeenCalledWith("/home/docs");
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("shows a local binary file in its folder instead of the editor", async () => {
    await render();
    await mouse(row("photo.png"), "dblclick");
    expect(onOpenFile).not.toHaveBeenCalled();
    expect(showFileInFolder).toHaveBeenCalledWith("/home/photo.png", "photo.png");
  });

  it("copies a remote binary file to the local pane instead of the editor", async () => {
    side = "remote";
    await render();
    await mouse(row("photo.png"), "dblclick");
    expect(onOpenFile).not.toHaveBeenCalled();
    expect(onCopy).toHaveBeenCalledWith([expect.objectContaining({ name: "photo.png" })]);
  });
});

describe("the row menu's Copy to <other pane> (#9598)", () => {
  it("leads the menu, names the other pane and shows F5", async () => {
    await render();
    await openMenu("notes.txt");
    const item = q("transfer-pane-local-menu-copy-to-other")!;
    expect(item).not.toBeNull();
    expect(item.textContent).toContain("Copy to web-01");
    expect(item.textContent).toContain("F5");
    const items = Array.from(document.querySelectorAll('[role="menuitem"]'));
    expect(items[0]).toBe(item);
  });

  it("copies the row to the other pane", async () => {
    side = "remote";
    await render();
    await openMenu("notes.txt");
    const item = q("transfer-pane-remote-menu-copy-to-other")!;
    expect(item.textContent).toContain("Copy to Local");
    await act(async () => item.click());
    expect(onCopy).toHaveBeenCalledWith([expect.objectContaining({ name: "notes.txt" })]);
  });

  it("counts the selection the row is in", async () => {
    await render();
    await mouse(row("notes.txt"), "click");
    await mouse(row("todo.md"), "click", { shiftKey: true });
    await openMenu("todo.md");
    const item = q("transfer-pane-local-menu-copy-to-other")!;
    expect(item.textContent).toContain("Copy 3 items to web-01");
    await act(async () => item.click());
    expect(onCopy.mock.calls[0][0]).toHaveLength(3);
  });

  it("is off with the arrow's reason while the other pane cannot take it", async () => {
    blocker = { kind: "choose-remote" };
    await render();
    await openMenu("notes.txt");
    const item = q("transfer-pane-local-menu-copy-to-other")!;
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("Choose a remote connection first");
    await act(async () => item.click());
    expect(onCopy).not.toHaveBeenCalled();
  });
});

describe("the row menu is the sidebar's file menu (#9598)", () => {
  it("offers Edit for a file, which opens it in the editor", async () => {
    await render();
    await openMenu("notes.txt");
    const edit = q("transfer-pane-local-menu-edit")!;
    expect(edit).not.toBeNull();
    await act(async () => edit.click());
    expect(onOpenFile).toHaveBeenCalledWith(expect.objectContaining({ name: "notes.txt" }));
  });

  it("leaves out the rows that act through the sidebar browser", async () => {
    await render();
    await openMenu("notes.txt");
    for (const id of ["copy", "cut", "paste", "move-to", "copy-to", "download"]) {
      expect(q(`transfer-pane-local-menu-${id}`), id).toBeNull();
    }
    for (const id of ["edit", "open-in-explorer", "copy-text", "rename", "delete"]) {
      expect(q(`transfer-pane-local-menu-${id}`), id).not.toBeNull();
    }
    // New folder is the list's, not the row's (#9714).
    expect(q("transfer-pane-local-menu-new-folder")).toBeNull();
  });

  it("draws no empty group between a local folder's rows", async () => {
    await render();
    await openMenu("docs");
    const menu = document.querySelector('[role="menu"]')!;
    const kids = Array.from(menu.querySelectorAll('[role="menuitem"], [role="separator"]'));
    const roles = kids.map((k) => k.getAttribute("role"));
    for (let i = 1; i < roles.length; i++) {
      expect(roles[i] === "separator" && roles[i - 1] === "separator", `at ${i}`).toBe(false);
    }
  });
});

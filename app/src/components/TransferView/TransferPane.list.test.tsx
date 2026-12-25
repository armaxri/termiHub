/**
 * A transfer-view pane's file list (#6643): virtualized rows, the sidebar's
 * sort headers and filter box, a hidden-files toggle, the Modified column, and
 * the row menu / keys for rename, delete and new folder.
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

import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { findFileBrowserAction } from "@/test/fileBrowserMenu";
import { TransferPane } from "./TransferPane";
import type { PaneListing } from "./usePaneListing";

/** The local pane's test-id prefix, its action row's too (#8315). */
const PREFIX = "transfer-pane-local";

setupVirtualListSizing({
  listClass: "transfer-pane__list",
  innerClass: "transfer-pane__list-inner",
  height: 280, // ten 28px rows
});

function entry(name: string, extra: Partial<FileEntry> = {}): FileEntry {
  return {
    name,
    path: `/home/${name}`,
    isDirectory: false,
    size: 1,
    modified: "",
    permissions: null,
    ...extra,
  } as FileEntry;
}

const SMALL = [
  entry("big.iso", { size: 9000, modified: "2026-01-01T00:00:00Z" }),
  entry(".env", { size: 3 }),
  entry("a.txt", { size: 20, modified: "2026-06-01T00:00:00Z" }),
  entry("docs", { isDirectory: true, size: 0 }),
];

function makeListing(entries: FileEntry[]): PaneListing {
  return {
    path: "/home",
    entries,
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
/** Which pane the harness renders; a test may switch it to the remote side. */
let pane: { side: "local" | "remote"; title: string } = { side: "local", title: "Local" };

/** The pane with its own selection state, as the view holds it. */
function Harness() {
  const [, setSelected] = useState<ReadonlySet<string>>(new Set());
  return (
    <TooltipProvider>
      <DndContext>
        <TransferPane
          side={pane.side}
          title={pane.title}
          listing={listing}
          onSelectionChange={setSelected}
          onCopy={vi.fn()}
          canCopy
          bookmarkScope={null}
        />
      </DndContext>
    </TooltipProvider>
  );
}

async function render(entries: FileEntry[]) {
  listing = makeListing(entries);
  await act(async () => root.render(<Harness />));
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const rowNames = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-testid^=transfer-pane-local-row-]")).map(
    (r) => r.dataset.testid!.replace("transfer-pane-local-row-", "")
  );

async function click(el: HTMLElement | null, init: MouseEventInit = {}) {
  expect(el).not.toBeNull();
  await act(async () => {
    el!.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  });
}

async function key(k: string, init: KeyboardEventInit = {}) {
  const list = q(`transfer-pane-${pane.side}-list`)!;
  await act(async () => {
    list.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...init }));
  });
}

async function type(el: HTMLElement | null, value: string) {
  const input = el as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  useAppStore.setState((s) => ({ layoutConfig: { ...s.layoutConfig, showHiddenFiles: false } }));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("TransferPane list (#6643)", () => {
  it("mounts only the visible window of a large folder", async () => {
    const many = Array.from({ length: 3000 }, (_, i) =>
      entry(`file-${String(i).padStart(4, "0")}`)
    );
    await render(many);
    const mounted = rowNames();
    expect(mounted[0]).toBe("file-0000");
    expect(mounted.length).toBeGreaterThan(5);
    expect(mounted.length).toBeLessThan(40);
    // End moves the cursor to the last row and mounts it.
    await key("End");
    expect(q("transfer-pane-local-row-file-2999")?.getAttribute("aria-selected")).toBe("true");
  });

  it("sorts folders first by name, then by the clicked column", async () => {
    await render(SMALL);
    expect(rowNames()).toEqual(["docs", "a.txt", "big.iso"]);
    await click(q("transfer-pane-local-sort-size"));
    expect(rowNames()).toEqual(["docs", "a.txt", "big.iso"]);
    await click(q("transfer-pane-local-sort-size"));
    expect(rowNames()).toEqual(["docs", "big.iso", "a.txt"]);
    expect(q("transfer-pane-local-sort-size")?.getAttribute("aria-label")).toBe(
      "Size, sorted descending"
    );
    await click(q("transfer-pane-local-sort-modified"));
    expect(rowNames()).toEqual(["docs", "big.iso", "a.txt"]);
  });

  it("filters by name and drops filtered rows from the selection", async () => {
    await render(SMALL);
    await key("a", { ctrlKey: true, code: "KeyA" });
    expect(document.querySelectorAll("[aria-selected=true]")).toHaveLength(3);
    await type(q("transfer-pane-local-filter"), "iso");
    expect(rowNames()).toEqual(["big.iso"]);
    expect(document.querySelectorAll("[aria-selected=true]")).toHaveLength(1);
    await type(q("transfer-pane-local-filter"), "nope");
    // The one sidebar no-results state (#8572): names the query, offers Clear search.
    const block = q("transfer-pane-local-no-results");
    expect(block?.textContent).toContain("No files match");
    expect(block?.textContent).toContain("nope");
    expect(q("transfer-pane-local-sort-name")).toBeNull();
    await click(q("transfer-pane-local-no-results-clear"));
    expect(q("transfer-pane-local-no-results")).toBeNull();
    expect(rowNames()).toHaveLength(3);
  });

  it("highlights the search's match in a row's name (#8603)", async () => {
    await render(SMALL);
    await type(q("transfer-pane-local-filter"), "ISO");
    const row = q("transfer-pane-local-row-big.iso");
    expect(row?.querySelector("mark.search-match")?.textContent).toBe("iso");
    expect(row?.textContent).toContain("big.iso");
  });

  it("uses the one sidebar search, Search files (#8572)", async () => {
    await render(SMALL);
    const field = q("transfer-pane-local-filter") as HTMLInputElement;
    expect(field.placeholder).toBe("Search files");
    expect(field.closest(".sidebar-search")).toBeTruthy();
  });

  it("shows dotfiles, dimmed, when the preference was never set (#7145)", async () => {
    useAppStore.setState((s) => {
      const { showHiddenFiles: _unset, ...layoutConfig } = s.layoutConfig;
      return { layoutConfig };
    });
    await render(SMALL);
    expect(rowNames()).toContain(".env");
    const hiddenName = q("transfer-pane-local-row-.env")?.querySelector(".file-browser__name");
    expect(hiddenName?.classList.contains("file-browser__name--hidden")).toBe(true);
    const plainName = q("transfer-pane-local-row-a.txt")?.querySelector(".file-browser__name");
    expect(plainName?.classList.contains("file-browser__name--hidden")).toBe(false);
    // "Show hidden files" in the pane's "…" menu, as in the sidebar (#8315).
    const toggle = await findFileBrowserAction("transfer-pane-local-toggle-hidden", PREFIX);
    expect(toggle?.getAttribute("aria-checked")).toBe("true");
    // The toggle still hides them.
    await click(toggle);
    expect(rowNames()).not.toContain(".env");
  });

  it("hides dotfiles when the saved preference is false, until the toggle shows them", async () => {
    await render(SMALL);
    expect(rowNames()).not.toContain(".env");
    const toggle = await findFileBrowserAction("transfer-pane-local-toggle-hidden", PREFIX);
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
    await click(toggle);
    expect(rowNames()).toContain(".env");
    const again = await findFileBrowserAction("transfer-pane-local-toggle-hidden", PREFIX);
    expect(again?.getAttribute("aria-checked")).toBe("true");
  });

  it("shows a Modified column with the full time as the tooltip", async () => {
    await render(SMALL);
    const cell = q("transfer-pane-local-row-a.txt")!.querySelector(".file-browser__modified");
    expect(cell?.textContent).not.toBe("");
    expect(cell?.getAttribute("title")).toBeTruthy();
    expect(q("transfer-pane-local-sort-modified")).not.toBeNull();
  });

  it("renames the cursor's entry inline with F2 (#7911)", async () => {
    await render(SMALL);
    await key("ArrowDown"); // a.txt
    await key("F2");
    const input = q("transfer-pane-local-rename-input") as HTMLInputElement;
    expect(input.value).toBe("a.txt");
    expect(q("transfer-pane-local-name-dialog")).toBeNull();
    const enter = () =>
      act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
    await type(input, "docs");
    await enter();
    expect(document.body.textContent).toContain("“docs” already exists here.");
    await type(input, "b.txt");
    await enter();
    expect(listing.ops.rename).toHaveBeenCalledWith("/home/a.txt", "/home/b.txt");
    expect(listing.refresh).toHaveBeenCalled();
  });

  it("names the remote host and a folder's contents in the delete confirm (#7100)", async () => {
    pane = { side: "remote", title: "alice@db (SFTP)" };
    try {
      await render(SMALL);
      q("transfer-pane-remote-list")!.focus();
      await key("Delete");
      const dialog = q("confirm-delete-dialog");
      expect(dialog?.textContent).toContain("Delete “docs” on alice@db (SFTP)?");
      expect(dialog?.textContent).toContain(
        "The folder is deleted with everything in it. This cannot be undone."
      );
    } finally {
      pane = { side: "local", title: "Local" };
    }
  });

  it("deletes the selection after confirming", async () => {
    await render(SMALL);
    await key("ArrowDown");
    await key("ArrowDown", { shiftKey: true });
    await key("Delete");
    expect(document.body.textContent).toContain("Delete 2 items?");
    await click(q("confirm-delete-confirm"));
    expect(listing.ops.remove).toHaveBeenCalledTimes(2);
    expect(vi.mocked(listing.ops.remove).mock.calls.map(([e]) => e.name)).toEqual([
      "a.txt",
      "big.iso",
    ]);
  });

  it("offers open, rename, delete and new folder in a folder row's menu", async () => {
    await render(SMALL);
    const row = q("transfer-pane-local-row-docs")!;
    await act(async () => {
      row.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })
      );
    });
    expect(row.getAttribute("aria-selected")).toBe("true");
    for (const item of ["open", "rename", "delete", "new-folder"]) {
      expect(q(`transfer-pane-local-menu-${item}`), item).not.toBeNull();
    }
    await click(q("transfer-pane-local-menu-new-folder"));
    const input = q("transfer-pane-local-name-dialog-input");
    expect(input).not.toBeNull();
    await type(input, "fresh");
    await act(async () => {
      input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(listing.ops.mkdir).toHaveBeenCalledWith("/home/fresh");
  });
});

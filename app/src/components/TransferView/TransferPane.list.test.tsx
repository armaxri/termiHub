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

import { TooltipProvider, toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { tooltipOf } from "@/test/tooltip";
import { findFileBrowserAction } from "@/test/fileBrowserMenu";
import { trashReceipt } from "@/test/fileBrowserBackend";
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
      // Only the local pane has a Trash (#8802).
      trash:
        pane.side === "local"
          ? vi.fn((entry: FileEntry) => Promise.resolve(trashReceipt(entry.path)))
          : undefined,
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
          otherTitle="Other"
          onOpenFile={vi.fn()}
          copyBlocker={{ kind: "none" }}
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

/** Open the menu of the list's empty space, where New folder is (#9714). */
async function openEmptySpaceMenu() {
  const list = q(`transfer-pane-${pane.side}-list`)!;
  await act(async () => {
    list.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })
    );
  });
}

/**
 * Choose the open menu's "New folder". The field opens once the menu has
 * handed focus back, on Radix's own timer (#8803): that timer is faked so the
 * hand-over runs inside `act`.
 */
async function chooseNewFolder() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await click(q(`transfer-pane-${pane.side}-menu-new-folder`));
    await act(async () => {
      vi.runOnlyPendingTimers();
    });
  } finally {
    vi.useRealTimers();
  }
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
  useAppStore.setState((s) => ({
    layoutConfig: { ...s.layoutConfig, showHiddenFiles: false, transferSort: undefined },
  }));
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

  it("opens with the last sort used in a pane (#10180)", async () => {
    await render(SMALL);
    await click(q("transfer-pane-local-sort-size"));
    await click(q("transfer-pane-local-sort-size"));
    expect(useAppStore.getState().layoutConfig.transferSort).toEqual({ key: "size", dir: "desc" });

    // The view closes and opens again: the pane starts where it was left.
    act(() => root.unmount());
    root = createRoot(container);
    await render(SMALL);
    expect(rowNames()).toEqual(["docs", "big.iso", "a.txt"]);
    expect(q("transfer-pane-local-sort-size")?.getAttribute("aria-label")).toBe(
      "Size, sorted descending"
    );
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
    // The shared tooltip names the full time, not a native title (#9919).
    expect(cell?.hasAttribute("title")).toBe(false);
    act(() => {
      cell?.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    });
    const armed = q("transfer-pane-local-row-a.txt")!.querySelector(".file-browser__modified");
    expect(tooltipOf(armed)).toBeTruthy();
    expect(q("transfer-pane-local-sort-modified")).not.toBeNull();
  });

  it("renames the cursor's entry inline with F2 (#7911)", async () => {
    await render(SMALL);
    await key("ArrowDown"); // a.txt
    await key("F2");
    const input = q("transfer-pane-local-rename-input") as HTMLInputElement;
    expect(input.value).toBe("a.txt");
    const enter = () =>
      act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
    await type(input, "docs");
    await enter();
    expect(document.body.textContent).toContain("“docs” already exists here.");
    // The sidebar's rules (#8803): no separator, no "..".
    await type(input, "x/b.txt");
    await enter();
    expect(q("inline-rename-error")?.textContent).toBe("A name cannot contain / or \\.");
    await type(input, "..");
    await enter();
    expect(q("inline-rename-error")?.textContent).toBe("“..” is not a valid name.");
    expect(listing.ops.rename).not.toHaveBeenCalled();
    await type(input, "b.txt");
    await enter();
    expect(listing.ops.rename).toHaveBeenCalledWith("/home/a.txt", "/home/b.txt");
    expect(listing.refresh).toHaveBeenCalled();
  });

  it("keeps focus on a renamed entry at its new sorted place (#8931)", async () => {
    const logs = (first: string) => [
      entry(first),
      ...Array.from({ length: 300 }, (_, i) => entry(`service-${String(i).padStart(3, "0")}.log`)),
    ];
    await render(logs("aaa.log"));
    await key("F2"); // the cursor starts on aaa.log
    const input = q("transfer-pane-local-rename-input") as HTMLInputElement;
    await type(input, "zzz.log");
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(listing.ops.rename).toHaveBeenCalledWith("/home/aaa.log", "/home/zzz.log");
    // The pane lists the folder again: the renamed entry sorts to the bottom.
    listing = { ...listing, entries: logs("zzz.log") };
    await act(async () => root.render(<Harness />));
    const row = q("transfer-pane-local-row-zzz.log");
    expect(row).not.toBeNull();
    expect(row!.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(row);
  });

  it("names the remote host and a folder's contents in the delete confirm (#7100)", async () => {
    pane = { side: "remote", title: "alice@db (SFTP)" };
    try {
      await render(SMALL);
      q("transfer-pane-remote-list")!.focus();
      await key("Delete");
      const dialog = q("confirm-delete-dialog");
      expect(dialog?.textContent).toContain("Permanently delete “docs” on alice@db (SFTP)?");
      expect(dialog?.textContent).toContain(
        "The folder is deleted with everything in it. " +
          "alice@db (SFTP) has no Trash, so this cannot be undone."
      );
    } finally {
      pane = { side: "local", title: "Local" };
    }
  });

  it("moves the local selection to the Trash without asking (#8802)", async () => {
    await render(SMALL);
    await key("ArrowDown");
    await key("ArrowDown", { shiftKey: true });
    await key("Delete");
    expect(q("confirm-delete-dialog")).toBeNull();
    expect(vi.mocked(listing.ops.trash!).mock.calls.map(([e]) => e.name)).toEqual([
      "a.txt",
      "big.iso",
    ]);
    expect(listing.ops.remove).not.toHaveBeenCalled();
    expect(listing.refresh).toHaveBeenCalled();
  });

  it("deletes the selection permanently after confirming Shift+Delete", async () => {
    await render(SMALL);
    await key("ArrowDown");
    await key("ArrowDown", { shiftKey: true });
    await key("Delete", { shiftKey: true });
    expect(document.body.textContent).toContain("Permanently delete 2 items?");
    await click(q("confirm-delete-confirm"));
    expect(listing.ops.remove).toHaveBeenCalledTimes(2);
    expect(vi.mocked(listing.ops.remove).mock.calls.map(([e]) => e.name)).toEqual([
      "a.txt",
      "big.iso",
    ]);
    expect(listing.ops.trash).not.toHaveBeenCalled();
  });

  it("deletes every item and names the ones that failed, like the sidebar (#8802)", async () => {
    const failure = vi.spyOn(toast, "failure");
    pane = { side: "remote", title: "alice@db (SFTP)" };
    try {
      await render(SMALL);
      vi.mocked(listing.ops.remove).mockImplementation((e) =>
        e.name === "a.txt" ? Promise.reject(new Error("denied")) : Promise.resolve()
      );
      q("transfer-pane-remote-list")!.focus();
      // Select all three visible rows (.env is hidden).
      await key("a", { ctrlKey: true });
      await key("Delete");
      await click(q("confirm-delete-confirm"));
      await act(async () => {
        await Promise.resolve();
      });
      // The first failure does not stop the rest.
      expect(listing.ops.remove).toHaveBeenCalledTimes(3);
      expect(failure).toHaveBeenCalledWith({
        title: "Couldn't delete 1 item",
        reason: "a.txt (2 items deleted)",
      });
      expect(listing.refresh).toHaveBeenCalled();
    } finally {
      pane = { side: "local", title: "Local" };
      failure.mockRestore();
    }
  });

  it("offers open, rename and delete in a folder row's menu, New folder in the list's", async () => {
    await render(SMALL);
    const row = q("transfer-pane-local-row-docs")!;
    await act(async () => {
      row.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })
      );
    });
    expect(row.getAttribute("aria-selected")).toBe("true");
    for (const item of ["open", "rename", "delete", "delete-permanently"]) {
      expect(q(`transfer-pane-local-menu-${item}`), item).not.toBeNull();
    }
    // New folder acts on the pane's folder, not the row (#9714).
    expect(q("transfer-pane-local-menu-new-folder")).toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await openEmptySpaceMenu();
    await chooseNewFolder();
    const input = q("transfer-pane-local-new-folder-input");
    expect(input).not.toBeNull();
    await type(input, "fresh");
    await act(async () => {
      input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(listing.ops.mkdir).toHaveBeenCalledWith("/home/fresh");
    expect(q("transfer-pane-local-new-folder-input")).toBeNull();
  });

  describe("new folder names (#8803)", () => {
    async function openNewFolder() {
      await openEmptySpaceMenu();
      await chooseNewFolder();
      const input = q(`transfer-pane-${pane.side}-new-folder-input`) as HTMLInputElement;
      // The inline row of the list, on the rename field: no dialog.
      expect(input.closest(".file-list__new-entry")).not.toBeNull();
      expect(input.closest("[data-inline-rename]")).not.toBeNull();
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      return input;
    }
    async function enter(input: HTMLInputElement, value: string) {
      await type(input, value);
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
    }

    it("refuses /, .. and an existing name in the field", async () => {
      await render(SMALL);
      const input = await openNewFolder();
      await enter(input, "a/b");
      expect(q("inline-rename-error")?.textContent).toBe("A name cannot contain / or \\.");
      await enter(input, "..");
      expect(q("inline-rename-error")?.textContent).toBe("“..” is not a valid name.");
      await enter(input, "docs");
      expect(q("inline-rename-error")?.textContent).toBe("“docs” already exists here.");
      expect(listing.ops.mkdir).not.toHaveBeenCalled();
    });

    describe("on Windows (#8836)", () => {
      let agent: { mockRestore: () => void };
      beforeEach(() => {
        agent = vi
          .spyOn(window.navigator, "userAgent", "get")
          .mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
      });
      afterEach(() => {
        agent.mockRestore();
        pane = { side: "local", title: "Local" };
      });

      it("refuses names Windows can't hold in the local pane", async () => {
        await render(SMALL);
        const input = await openNewFolder();
        await enter(input, "COM1");
        expect(q("inline-rename-error")?.textContent).toBe(
          "“COM1” is reserved by Windows. Choose another name."
        );
        await enter(input, "a:b");
        expect(q("inline-rename-error")?.textContent).toBe(
          'A name on Windows cannot contain < > : " | ? or *.'
        );
        await enter(input, "notes.");
        expect(q("inline-rename-error")?.textContent).toBe(
          "A name on Windows cannot end with a dot or a space."
        );
        expect(listing.ops.mkdir).not.toHaveBeenCalled();
      });

      it("keeps the POSIX rules in the remote pane", async () => {
        pane = { side: "remote", title: "host" };
        await render(SMALL);
        const input = await openNewFolder();
        await enter(input, "CON");
        expect(listing.ops.mkdir).toHaveBeenCalledWith("/home/CON");
      });
    });

    it("selects, focuses and scrolls to the new folder (#8931)", async () => {
      const folders = Array.from({ length: 300 }, (_, i) =>
        entry(`folder-${String(i).padStart(3, "0")}`, { isDirectory: true })
      );
      await render([entry("docs", { isDirectory: true }), ...folders]);
      const input = await openNewFolder();
      await enter(input, "zz-new");
      expect(q("transfer-pane-local-new-folder-input")).toBeNull();
      // The pane lists the folder again, with the new one far below the window.
      listing = {
        ...listing,
        entries: [...listing.entries, entry("zz-new", { path: "/home/zz-new", isDirectory: true })],
      };
      await act(async () => root.render(<Harness />));
      const row = q("transfer-pane-local-row-zz-new");
      expect(row).not.toBeNull();
      expect(row!.getAttribute("aria-selected")).toBe("true");
      expect(document.activeElement).toBe(row);
    });

    it("keeps the field on the typed name when the folder cannot be made", async () => {
      await render(SMALL);
      vi.mocked(listing.ops.mkdir).mockRejectedValueOnce(new Error("permission denied"));
      const input = await openNewFolder();
      await enter(input, "locked");
      expect(listing.ops.mkdir).toHaveBeenCalledWith("/home/locked");
      const field = q("transfer-pane-local-new-folder-input") as HTMLInputElement;
      expect(field.value).toBe("locked");
      expect(q("inline-rename-error")?.textContent).toContain("locked");
      // Fixed and tried again, it closes once the folder exists.
      await enter(field, "open");
      expect(listing.ops.mkdir).toHaveBeenCalledWith("/home/open");
      expect(q("transfer-pane-local-new-folder-input")).toBeNull();
    });
  });
});

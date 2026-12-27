/**
 * A transfer pane's empty folder (#8805): a folder holding only hidden entries
 * says so and offers Show hidden files; a truly empty one offers New folder; a
 * search that matches nothing is the shared no-results block with Clear search.
 * The File browser shows the same `FileListEmpty`.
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
/** Which pane the harness renders. */
const pane: { side: "local" | "remote"; title: string } = { side: "local", title: "Local" };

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

const HIDDEN_ONLY = [entry(".ssh", { isDirectory: true, size: 0 }), entry(".profile")];

describe("TransferPane empty folder (#8805)", () => {
  it("says a folder of hidden entries holds only hidden items, and Show hidden files lists them", async () => {
    await render(HIDDEN_ONLY);
    const empty = q("transfer-pane-local-empty");
    expect(empty?.querySelector(".ui-empty__title")?.textContent).toBe("Only hidden items here");
    expect(empty?.textContent).toContain("2 hidden items");
    expect(empty?.textContent).not.toContain("This folder is empty");
    await click(q("transfer-pane-local-empty-show-hidden"));
    expect(rowNames().sort()).toEqual([".profile", ".ssh"]);
    expect(q("transfer-pane-local-empty")).toBeNull();
    // The pane's own toggle flipped with it.
    const toggle = await findFileBrowserAction("transfer-pane-local-toggle-hidden", PREFIX);
    expect(toggle?.getAttribute("aria-checked")).toBe("true");
  });

  it("counts one hidden item in the singular", async () => {
    await render([entry(".env")]);
    expect(q("transfer-pane-local-empty")?.textContent).toContain("1 hidden item");
  });

  it("says a truly empty folder is empty and offers New folder", async () => {
    await render([]);
    const empty = q("transfer-pane-local-empty");
    expect(empty?.querySelector(".ui-empty__title")?.textContent).toBe("This folder is empty");
    expect(q("transfer-pane-local-empty-show-hidden")).toBeNull();
    await click(q("transfer-pane-local-empty-new-folder"));
    expect(q("transfer-pane-local-new-folder-input")).not.toBeNull();
  });

  it("a search left over a folder whose rows all hid says no files match, with Clear search", async () => {
    useAppStore.setState((s) => ({ layoutConfig: { ...s.layoutConfig, showHiddenFiles: true } }));
    await render(HIDDEN_ONLY);
    await type(q("transfer-pane-local-filter"), ".ss");
    expect(rowNames()).toEqual([".ssh"]);
    // Hidden files off while searching: every row hides.
    await click(await findFileBrowserAction("transfer-pane-local-toggle-hidden", PREFIX));
    expect(rowNames()).toEqual([]);
    expect(q("transfer-pane-local-empty")).toBeNull();
    const noResults = document.querySelector(".sidebar-no-results");
    expect(noResults?.textContent).toContain("No files match");
    const clear = Array.from(noResults!.querySelectorAll("button")).find(
      (b) => b.textContent === "Clear search"
    );
    await click(clear ?? null);
    expect(q("transfer-pane-local-empty")?.textContent).toContain("Only hidden items here");
  });
});

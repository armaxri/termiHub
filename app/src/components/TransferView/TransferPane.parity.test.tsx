/**
 * The transfer view's panes and the sidebar file browser draw a file listing
 * the same way (#8315): the same row cells (folder colour, symlink glyph and
 * "→ target"), the same Up glyph and the same action row, in the same order.
 * They also offer the same Copy path / Copy name / New folder (#8390).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { DndContext } from "@dnd-kit/core";
import type { FileEntry } from "@/types/connection";

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

import { TooltipProvider } from "@/components/ui";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { findFileBrowserAction, openCopyAsText } from "@/test/fileBrowserMenu";
import { buildFileBrowserActions } from "@/components/Sidebar/fileBrowserHeaderActions";
import { TransferPane } from "./TransferPane";
import type { PaneListing } from "./usePaneListing";

setupVirtualListSizing({
  listClass: "transfer-pane__list",
  innerClass: "transfer-pane__list-inner",
  height: 280,
});

const ENTRIES: FileEntry[] = [
  { name: "docs", path: "/srv/docs", isDirectory: true, size: 0, modified: "" },
  {
    name: "current",
    path: "/srv/current",
    isDirectory: true,
    isSymlink: true,
    symlinkTarget: "releases/2026.12.1",
    size: 0,
    modified: "",
  },
  { name: "a.txt", path: "/srv/a.txt", isDirectory: false, size: 3, modified: "" },
] as FileEntry[];

function makeListing(): PaneListing {
  const done = () => Promise.resolve();
  return {
    path: "/srv",
    entries: ENTRIES,
    loading: false,
    error: null,
    navigate: vi.fn(done),
    refresh: vi.fn(done),
    retry: vi.fn(done),
    dismissError: vi.fn(),
    up: vi.fn(done),
    backTarget: "/home",
    forwardTarget: null,
    back: vi.fn(done),
    forward: vi.fn(done),
    ops: {
      list: vi.fn(() => Promise.resolve([])),
      mkdir: vi.fn(done),
      rename: vi.fn(done),
      remove: vi.fn(done),
    },
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <TooltipProvider>
        <DndContext>
          <TransferPane
            side="remote"
            title="web-01"
            listing={makeListing()}
            onSelectionChange={vi.fn()}
            onCopy={vi.fn()}
            otherTitle="Other"
            onOpenFile={vi.fn()}
            copyBlocker={{ kind: "none" }}
            bookmarkScope="connection:c1"
          />
        </DndContext>
      </TooltipProvider>
    )
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const row = (name: string) => q(`transfer-pane-remote-row-${name}`)!;

/** The sidebar's action list, for comparing ids, order and glyphs. */
function sidebarActions() {
  const noop = () => undefined;
  return buildFileBrowserActions({
    mode: "session",
    currentPath: "/srv",
    isLoading: false,
    reducedMotion: false,
    hasCwd: false,
    canCd: false,
    showHiddenFiles: true,
    vscodeAvailable: false,
    fileManagerLabel: "Reveal",
    pasteTooltip: null,
    bookmarksMenu: null,
    backTarget: "/home",
    forwardTarget: null,
    onBack: noop,
    onForward: noop,
    onNavigateUp: noop,
    onNavigateToCwd: noop,
    onCdHere: noop,
    onRefresh: noop,
    onOpenTransferView: noop,
    onToggleHidden: noop,
    onOpenInFileManager: noop,
    onOpenInVscode: noop,
    onUpload: noop,
    onUploadFolder: noop,
    onPaste: noop,
    onNewFile: noop,
    onNewFolder: noop,
    onCopyPath: noop,
    sort: { key: "name", dir: "asc" },
    sortInMenu: false,
    onSort: noop,
  });
}

describe("transfer pane rows draw like the sidebar's (#8315)", () => {
  it("colours a folder's glyph like the sidebar", () => {
    const icon = row("docs").querySelector("svg.file-browser__icon");
    expect(icon?.classList.contains("file-browser__icon--folder")).toBe(true);
  });

  it("marks a symlink with the link glyph and its target", () => {
    const link = row("current");
    expect(link.querySelector("svg.file-browser__icon--symlink")).not.toBeNull();
    expect(q("file-row-target-current")?.textContent).toContain("releases/2026.12.1");
    expect(link.getAttribute("aria-label")).toBe(
      "current, symbolic link to a folder, target releases/2026.12.1"
    );
  });

  it("draws the sidebar's name and data cells", () => {
    expect(row("a.txt").querySelector(".file-browser__name")?.textContent).toBe("a.txt");
    expect(row("a.txt").querySelector(".file-browser__size")).not.toBeNull();
  });
});

describe("transfer pane header draws like the sidebar's (#8315)", () => {
  it("puts the pinned navigation in the sidebar's order, Up with its glyph", () => {
    const row = q("transfer-pane-remote-actions")!;
    const buttons = Array.from(row.querySelectorAll<HTMLElement>("button[data-icon], button"))
      .map((b) => b.dataset.testid)
      .filter((id): id is string => !!id && id !== "transfer-pane-remote-more-actions");
    const pinned = sidebarActions()
      .filter((a) => a.pinned)
      .map((a) => a.testId.replace("file-browser", "transfer-pane-remote"));
    expect(buttons).toEqual(pinned);
    const sidebarUp = sidebarActions().find((a) => a.id === "up")!;
    expect(q("transfer-pane-remote-up")?.dataset.icon).toBe(sidebarUp.iconName);
    expect(q("transfer-pane-remote-up")?.dataset.icon).not.toBe("arrow-up");
    expect(q("transfer-pane-remote-up")?.getAttribute("aria-label")).toBe(
      "web-01: Go up one folder"
    );
  });

  it("keeps Bookmarks and Show hidden files in the '…' menu, in the sidebar's order", async () => {
    const bookmarks = await findFileBrowserAction(
      "transfer-pane-remote-bookmarks",
      "transfer-pane-remote"
    );
    const hidden = q("transfer-pane-remote-toggle-hidden");
    expect(bookmarks).not.toBeNull();
    expect(hidden?.getAttribute("role")).toBe("menuitemcheckbox");
    expect(
      bookmarks!.compareDocumentPosition(hidden!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    const order = sidebarActions().map((a) => a.id);
    expect(order.indexOf("bookmarks")).toBeLessThan(order.indexOf("toggle-hidden"));
  });

  it("takes rows and actions from the sidebar's components, not a copy", () => {
    const source = readFileSync("app/src/components/TransferView/TransferPane.tsx", "utf8");
    expect(source).toMatch(/\bFileRowCells\b/);
    expect(source).toMatch(/\bbuildFileNavActions\b/);
    expect(source).toMatch(/<FileBrowserActions\b/);
    // No glyphs of its own: they all come with the shared pieces.
    expect(source).not.toMatch(/from "lucide-react"/);
  });
});

describe("transfer pane offers the sidebar's path and name actions (#8390)", () => {
  it("ends the path bar with the sidebar's Copy path button", async () => {
    const button = q("transfer-pane-remote-path-copy");
    expect(button).not.toBeNull();
    expect(button?.getAttribute("aria-label")).toBe("Copy path");
    vi.mocked(writeText).mockClear();
    await act(async () => button!.click());
    expect(writeText).toHaveBeenCalledWith("/srv");
  });

  it("puts New folder and Copy path in the '…' menu, with the sidebar's labels", async () => {
    const copy = await findFileBrowserAction(
      "transfer-pane-remote-copy-path",
      "transfer-pane-remote"
    );
    const newFolder = q("transfer-pane-remote-new-folder");
    expect(copy?.textContent).toContain("Copy path");
    expect(newFolder?.textContent).toContain("New folder");
    const sidebarCopy = sidebarActions().find((a) => a.id === "copy-path")!;
    expect(sidebarCopy.label).toBe("Copy path");
    vi.mocked(writeText).mockClear();
    await act(async () => copy!.click());
    expect(writeText).toHaveBeenCalledWith("/srv");
  });

  it("offers Copy name and Copy path under Copy as text, from the sidebar's items", async () => {
    const target = row("a.txt");
    await act(async () => {
      target.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })
      );
    });
    // One "Copy as text" row holds both, as in the sidebar (#8933, #8998).
    await openCopyAsText("transfer-pane-remote-menu");
    const copyName = q("transfer-pane-remote-menu-copy-name");
    const copyPath = q("transfer-pane-remote-menu-copy-path");
    expect(copyName?.textContent).toContain("Copy name");
    expect(copyPath?.textContent).toContain("Copy path");
    vi.mocked(writeText).mockClear();
    await act(async () => copyPath!.click());
    expect(writeText).toHaveBeenCalledWith("/srv/a.txt");
    const menu = readFileSync("app/src/components/TransferView/PaneRowMenu.tsx", "utf8");
    // The pane draws the sidebar's own file menu (#9598), which holds the row.
    expect(menu).toMatch(/<FileMenuItems\b/);
  });
});

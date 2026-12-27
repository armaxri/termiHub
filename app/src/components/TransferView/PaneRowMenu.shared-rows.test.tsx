/**
 * #8998: a transfer pane's row menu and the sidebar File browser's row menu
 * render the same shared rows for the same entry — "Copy as text ▸ Copy name /
 * Copy path", and the system file manager item for a local entry — so the two
 * menus cannot drift apart again.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("@/utils/showFileInFolder", () => ({ showFileInFolder: vi.fn(() => Promise.resolve()) }));

import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { OpenTestMenu } from "@/test/OpenTestMenu";
import { openCopyAsText } from "@/test/fileBrowserMenu";
import { FileMenuItems } from "@/components/Sidebar/FileBrowser";
import { showFileInFolder } from "@/utils/showFileInFolder";
import { fileManagerActionLabel } from "@/utils/platform";
import type { PaneSide } from "@/services/paneTransfer";
import type { FileEntry } from "@/types/connection";
import { PaneRowMenuItems } from "./PaneRowMenu";

setupSettingsRegion();

const file: FileEntry = {
  name: "notes.md",
  path: "/home/user/notes.md",
  isDirectory: false,
  size: 42,
  modified: "2026-01-01T00:00:00Z",
  permissions: null,
  writable: null,
};

const folder: FileEntry = { ...file, name: "docs", path: "/home/user/docs", isDirectory: true };

/** The rows both menus share (#8998), by test-id suffix. */
const SHARED_ROWS = ["copy-text", "copy-name", "copy-path", "open-in-explorer"];

const SIDEBAR_PREFIX = "file-menu";
const paneprefix = (side: PaneSide) => `transfer-pane-${side}-menu`;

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

function renderSidebar(entry: FileEntry, local: boolean) {
  act(() => {
    root.render(
      <OpenTestMenu container={container}>
        <FileMenuItems
          entry={entry}
          vscodeAvailable={false}
          onNavigate={vi.fn()}
          onContextAction={vi.fn()}
          onPaste={vi.fn()}
          hasClipboard={false}
          // The sidebar passes Share via in local mode only.
          onShareVia={local ? vi.fn() : undefined}
          local={local}
          testIdPrefix={SIDEBAR_PREFIX}
        />
      </OpenTestMenu>
    );
  });
}

function renderPane(entry: FileEntry, side: PaneSide) {
  act(() => {
    root.render(
      <OpenTestMenu container={container}>
        <PaneRowMenuItems
          side={side}
          entry={entry}
          targets={[entry]}
          otherTitle="Other"
          copyBlocker={{ kind: "none" }}
          onCopy={vi.fn()}
          onEdit={vi.fn()}
          onOpen={vi.fn()}
          onRename={vi.fn()}
          onDelete={vi.fn()}
          onNewFolder={vi.fn()}
        />
      </OpenTestMenu>
    );
  });
}

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** The shared rows the open menu offers, with their labels. */
async function sharedRows(prefix: string): Promise<Record<string, string>> {
  if (q(`${prefix}-copy-text`)) await openCopyAsText(prefix);
  const rows: Record<string, string> = {};
  for (const row of SHARED_ROWS) {
    const el = q(`${prefix}-${row}`);
    if (el) rows[row] = el.textContent?.trim() ?? "";
  }
  return rows;
}

const CASES: { what: string; entry: FileEntry; side: PaneSide }[] = [
  { what: "a local file", entry: file, side: "local" },
  { what: "a remote file", entry: file, side: "remote" },
  { what: "a local folder", entry: folder, side: "local" },
  { what: "a remote folder", entry: folder, side: "remote" },
];

describe("transfer pane and sidebar row menus share their rows (#8998)", () => {
  for (const { what, entry, side } of CASES) {
    it(`offers the same shared rows for ${what}`, async () => {
      renderSidebar(entry, side === "local");
      const sidebar = await sharedRows(SIDEBAR_PREFIX);
      act(() => root.unmount());
      root = createRoot(container);
      renderPane(entry, side);
      const pane = await sharedRows(paneprefix(side));
      expect(Object.keys(sidebar).length, "the sidebar offers shared rows").toBeGreaterThan(0);
      expect(pane).toEqual(sidebar);
    });
  }

  it("keeps Copy name and Copy path under Copy as text in the pane", () => {
    renderPane(file, "remote");
    expect(q("transfer-pane-remote-menu-copy-text")?.textContent).toContain("Copy as text");
    // Closed submenu: the copy items are not top-level rows.
    expect(q("transfer-pane-remote-menu-copy-name")).toBeNull();
    expect(q("transfer-pane-remote-menu-copy-path")).toBeNull();
  });

  it("shows a local file in its folder from the local pane", async () => {
    renderPane(file, "local");
    const item = q("transfer-pane-local-menu-open-in-explorer");
    expect(item?.textContent).toContain(fileManagerActionLabel());
    vi.mocked(showFileInFolder).mockClear();
    await act(async () => item!.click());
    expect(showFileInFolder).toHaveBeenCalledWith(file.path, file.name);
  });

  it("offers no file manager item in the remote pane", () => {
    renderPane(file, "remote");
    expect(q("transfer-pane-remote-menu-open-in-explorer")).toBeNull();
  });
});

describe("both menus render the one shared implementation (#8998, #9598)", () => {
  it("builds the sidebar menu's rows from FileEntryMenuRows", async () => {
    const { readFileSync } = await import("node:fs");
    const path = "app/src/components/Sidebar/FileBrowser.tsx";
    const source = readFileSync(path, "utf8");
    expect(source, path).toMatch(/<FileCopyTextSubmenu\b/);
    expect(source, path).toMatch(/<ShowInFileManagerItem\b/);
    // No hand-kept copies of the rows the shared block draws.
    expect(source, path).not.toMatch(/<MenuSubTrigger[^>]*copy-text/s);
    expect(source, path).not.toMatch(/<CopyNameMenuItem\b/);
  });

  it("builds the pane menu from the sidebar's FileMenuItems, with no rows of its own copied", async () => {
    const { readFileSync } = await import("node:fs");
    const path = "app/src/components/TransferView/PaneRowMenu.tsx";
    const source = readFileSync(path, "utf8");
    expect(source, path).toMatch(/<FileMenuItems\b/);
    for (const copy of [
      /<FileCopyTextSubmenu\b/,
      /<ShowInFileManagerItem\b/,
      /<DeleteMenuItems\b/,
      /<CopyNameMenuItem\b/,
      /> Rename\b/,
      /> Open\b/,
    ]) {
      expect(source, path).not.toMatch(copy);
    }
  });
});

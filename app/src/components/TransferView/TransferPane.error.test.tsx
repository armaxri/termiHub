/**
 * A transfer pane's failed listing (#8389): the sidebar file browser's error
 * block — failure glyph, reason, the "Retry won't help…" hint for a permanent
 * cause, Retry and Close — and no stale rows under it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { DndContext } from "@dnd-kit/core";
import type { FileEntry } from "@/types/connection";

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("@/components/Sidebar/FileBookmarksMenu", () => ({
  FileBookmarksSubmenu: () => null,
  FileBookmarksManageDialog: () => null,
}));

import { TooltipProvider } from "@/components/ui";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { TransferPane } from "./TransferPane";
import type { PaneListing } from "./usePaneListing";

setupVirtualListSizing({
  listClass: "transfer-pane__list",
  innerClass: "transfer-pane__list-inner",
  height: 280,
});

const ENTRIES: FileEntry[] = [
  { name: "a.txt", path: "/srv/a.txt", isDirectory: false, size: 3, modified: "" },
] as FileEntry[];

function makeListing(error: string | null): PaneListing {
  const done = () => Promise.resolve();
  return {
    path: "/srv",
    entries: ENTRIES,
    loading: false,
    error,
    navigate: vi.fn(done),
    refresh: vi.fn(done),
    retry: vi.fn(done),
    dismissError: vi.fn(),
    up: vi.fn(done),
    backTarget: null,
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

async function render(listing: PaneListing) {
  await act(async () =>
    root.render(
      <TooltipProvider>
        <DndContext>
          <TransferPane
            side="remote"
            title="web-01"
            listing={listing}
            onSelectionChange={vi.fn()}
            onCopy={vi.fn()}
            otherTitle="Other"
            onOpenFile={vi.fn()}
            copyBlocker={{ kind: "none" }}
            bookmarkScope={null}
          />
        </DndContext>
      </TooltipProvider>
    )
  );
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

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

const DENIED = "Couldn't list /var/www/private: Permission denied (os error 13)";

describe("a transfer pane's listing error (#8389)", () => {
  it("draws the sidebar's error block: glyph, reason, hint, Retry and Close", async () => {
    await render(makeListing(DENIED));
    const block = q("transfer-pane-remote-error")!;
    expect(block.getAttribute("role")).toBe("alert");
    expect(block.classList.contains("file-browser__error")).toBe(true);
    expect(block.querySelector('svg[data-icon="failure"]')).not.toBeNull();
    expect(block.textContent).toContain(DENIED);
    expect(q("transfer-pane-remote-error-hint")?.textContent).toBe(
      "Retry won't help until the permissions allow it."
    );
    expect(q("transfer-pane-remote-error-retry")?.textContent).toContain("Retry");
    // Retry won't help here, so staying in the shown folder leads (#8804).
    expect(q("transfer-pane-remote-error-dismiss")?.textContent).toBe("Stay in “srv”");
  });

  it("shows no hint for a cause Retry may fix", async () => {
    await render(makeListing("Couldn't list /srv: connection reset"));
    expect(q("transfer-pane-remote-error")).not.toBeNull();
    expect(q("transfer-pane-remote-error-hint")).toBeNull();
  });

  it("Retry lists the failed folder again; Close clears the error", async () => {
    const listing = makeListing(DENIED);
    await render(listing);
    await act(async () => q("transfer-pane-remote-error-retry")!.click());
    expect(listing.retry).toHaveBeenCalledTimes(1);
    await act(async () => q("transfer-pane-remote-error-dismiss")!.click());
    expect(listing.dismissError).toHaveBeenCalledTimes(1);
  });

  it("hides the last folder's rows while the listing failed", async () => {
    await render(makeListing(DENIED));
    expect(q("transfer-pane-remote-row-a.txt")).toBeNull();
    // Not "This folder is empty" either: the folder was never listed.
    expect(q("transfer-pane-remote-list")?.textContent).toBe("");
    await render(makeListing(null));
    expect(q("transfer-pane-remote-row-a.txt")).not.toBeNull();
  });

  it("renders the sidebar's component, not a copy", () => {
    const source = readFileSync("app/src/components/TransferView/TransferPane.tsx", "utf8");
    expect(source).toMatch(/<FileListingError\b/);
    expect(source).not.toMatch(/transfer-pane__error/);
  });
});

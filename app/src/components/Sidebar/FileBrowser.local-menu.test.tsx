/**
 * The local file browser's row menus (#8933): a file already on this computer
 * is saved as a copy, not downloaded; a remote one is still downloaded. Copy
 * name and Copy path share the "Copy as text" row, so the menu stays short.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { FileMenuItems, MultiSelectMenuItems } from "./FileBrowser";
import { OpenTestMenu } from "@/test/OpenTestMenu";
import { openCopyAsText } from "@/test/fileBrowserMenu";
import type { FileEntry } from "@/types/connection";

setupSettingsRegion();

const fileEntry: FileEntry = {
  name: "notes.md",
  path: "/home/user/notes.md",
  isDirectory: false,
  size: 42,
  modified: "2026-01-01T00:00:00Z",
  permissions: null,
  writable: null,
};

const dirEntry: FileEntry = {
  ...fileEntry,
  name: "docs",
  path: "/home/user/docs",
  isDirectory: true,
};

describe("FileMenuItems — local and remote wording (#8933)", () => {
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

  function renderMenu(entry: FileEntry, local: boolean, onContextAction = vi.fn()) {
    act(() => {
      root.render(
        <OpenTestMenu container={container}>
          <FileMenuItems
            entry={entry}
            vscodeAvailable={false}
            onNavigate={vi.fn()}
            onContextAction={onContextAction}
            onPaste={vi.fn()}
            hasClipboard={false}
            local={local}
            testIdPrefix="file-menu"
          />
        </OpenTestMenu>
      );
    });
    return onContextAction;
  }

  function renderMulti(local: boolean) {
    act(() => {
      root.render(
        <OpenTestMenu container={container}>
          <MultiSelectMenuItems
            count={3}
            onAction={vi.fn()}
            onPaste={vi.fn()}
            hasClipboard={false}
            local={local}
          />
        </OpenTestMenu>
      );
    });
  }

  const text = (id: string) =>
    document.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? null;

  it("saves a local file as a copy", () => {
    const onContextAction = renderMenu(fileEntry, true);
    expect(text("file-menu-download")).toBe("Save a copy…");
    act(() =>
      (document.querySelector('[data-testid="file-menu-download"]') as HTMLElement).click()
    );
    expect(onContextAction).toHaveBeenCalledWith(fileEntry, "download");
  });

  it("saves a local folder as a copy", () => {
    renderMenu(dirEntry, true);
    expect(text("file-menu-download")).toBe("Save a copy…");
  });

  it("still downloads a remote file", () => {
    renderMenu(fileEntry, false);
    expect(text("file-menu-download")).toBe("Download…");
  });

  it("saves a local selection as copies and downloads a remote one", () => {
    renderMulti(true);
    expect(text("multi-select-download")).toBe("Save a copy… (3 items)");
    renderMulti(false);
    expect(text("multi-select-download")).toBe("Download… (3 items)");
  });

  it("keeps Copy name and Copy path under one Copy as text row", async () => {
    const onContextAction = renderMenu(fileEntry, true);
    expect(text("file-menu-copy-text")).toBe("Copy as text");
    expect(document.querySelector('[data-testid="file-menu-copy-name"]')).toBeNull();
    await openCopyAsText();
    act(() =>
      (document.querySelector('[data-testid="file-menu-copy-path"]') as HTMLElement).click()
    );
    expect(onContextAction).toHaveBeenCalledWith(fileEntry, "copyPath");
  });
});

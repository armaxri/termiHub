/**
 * The local file browser's row menus (#8933, #9876): an entry's own action
 * (Edit for a file, Open for a folder) comes first, and a local entry has one
 * way to copy it to another folder, Copy to…; a remote one is still
 * downloaded, right after Edit. Copy name and Copy path share the "Copy as
 * text" row, so the menu stays short.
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

  /** The menu's rows, top to bottom, by their test ids. */
  const rowIds = () =>
    Array.from(container.querySelectorAll('[role="menuitem"]')).map((el) =>
      (el.getAttribute("data-testid") ?? "").replace(/^file-menu-/, "")
    );
  const copyElsewhereRows = () =>
    rowIds().filter((id) => id === "download" || id === "copy-to").length;

  it("leads a local file's menu with Edit and has one row that copies it elsewhere (#9876)", () => {
    const onContextAction = renderMenu(fileEntry, true);
    expect(rowIds()[0]).toBe("edit");
    expect(document.querySelector('[data-testid="file-menu-download"]')).toBeNull();
    expect(copyElsewhereRows()).toBe(1);
    act(() => (document.querySelector('[data-testid="file-menu-copy-to"]') as HTMLElement).click());
    expect(onContextAction).toHaveBeenCalledWith(fileEntry, "copyTo");
  });

  it("leads a local folder's menu with Open and offers no Save a copy (#9876)", () => {
    renderMenu(dirEntry, true);
    expect(rowIds()[0]).toBe("open");
    expect(document.querySelector('[data-testid="file-menu-download"]')).toBeNull();
    expect(copyElsewhereRows()).toBe(1);
  });

  it("still downloads a remote file, right after Edit", () => {
    renderMenu(fileEntry, false);
    expect(text("file-menu-download")).toBe("Download…");
    expect(rowIds().slice(0, 2)).toEqual(["edit", "download"]);
  });

  it("leads a remote folder's menu with Open and still downloads it", () => {
    renderMenu(dirEntry, false);
    expect(rowIds()[0]).toBe("open");
    expect(text("file-menu-download")).toBe("Download…");
  });

  it("copies a local selection only by Copy to… and downloads a remote one", () => {
    renderMulti(true);
    expect(document.querySelector('[data-testid="multi-select-download"]')).toBeNull();
    expect(text("multi-select-copy-to")).toBe("Copy to… (3 items)");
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

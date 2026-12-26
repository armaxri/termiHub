/**
 * A row whose name is not valid UTF-8 (#7735): its menu says why and disables
 * every action that would address the entry; only Copy name stays.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { FileMenuItems, fileRowAccessibleName } from "./FileBrowser";
import { OpenTestMenu } from "@/test/OpenTestMenu";
import { openCopyAsText } from "@/test/fileBrowserMenu";
import type { FileEntry } from "@/types/connection";

setupSettingsRegion();

const base: FileEntry = {
  name: "caf�.txt",
  path: "/home/user/caf�.txt",
  isDirectory: false,
  size: 3,
  modified: "2026-01-01T00:00:00Z",
  permissions: "rw-r--r--",
  writable: true,
};

const ADDRESSING = [
  "download",
  "edit",
  "vscode",
  "copy",
  "cut",
  "move-to",
  "copy-to",
  "copy-path",
  "rename",
  "permissions",
  "owner",
  "symlink",
  "delete",
];

describe("FileMenuItems — name that is not valid UTF-8 (#7735)", () => {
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

  /** Render the menu with its "Copy as text" submenu open (#8933). */
  async function renderMenu(entry: FileEntry) {
    const onContextAction = vi.fn();
    act(() => {
      root.render(
        <OpenTestMenu container={container}>
          <FileMenuItems
            entry={entry}
            vscodeAvailable
            canChangePermissions
            canChangeOwner
            canCreateSymlink
            onNavigate={vi.fn()}
            onContextAction={onContextAction}
            onPaste={vi.fn()}
            hasClipboard={false}
            testIdPrefix="file-menu"
          />
        </OpenTestMenu>
      );
    });
    await openCopyAsText();
    return onContextAction;
  }

  // The submenu renders outside the container, so look in the whole document.
  const item = (id: string) =>
    document.querySelector<HTMLElement>(`[data-testid="file-menu-${id}"]`);
  const note = () => container.querySelector('[data-testid="undecodable-name-menu-note"]');

  it("says why and disables every action that addresses the entry", async () => {
    const onContextAction = await renderMenu({ ...base, undecodableName: true });
    expect(note()?.textContent).toContain("not valid text (UTF-8)");
    for (const id of ADDRESSING) {
      expect(item(id), id).not.toBeNull();
      expect(item(id)?.getAttribute("data-disabled"), id).not.toBeNull();
    }
    expect(item("copy-name")?.getAttribute("data-disabled")).toBeNull();
    act(() => item("copy-name")!.click());
    expect(onContextAction).toHaveBeenCalledWith(expect.anything(), "copyName");
  });

  it("enables every action that works by the raw path (#7824, #7842)", async () => {
    const onContextAction = await renderMenu({
      ...base,
      undecodableName: true,
      rawPath: "Y2Fm6S50eHQ",
    });
    expect(note()?.textContent).toContain("its path can't be copied");
    const textOnly = ["vscode", "copy-path", "symlink"];
    for (const id of ADDRESSING) {
      const disabled = item(id)?.getAttribute("data-disabled");
      if (textOnly.includes(id)) expect(disabled, id).not.toBeNull();
      else expect(disabled, id).toBeNull();
    }
    act(() => item("edit")!.click());
    expect(onContextAction).toHaveBeenCalledWith(expect.anything(), "edit");
  });

  it("explains the limits on an item inside a raw folder (#7842)", async () => {
    await renderMenu({ ...base, name: "notes.txt", path: "\u0000raw:L2Mv6S9ub3Rlcy50eHQ" });
    // The note names the folder to rename (#7868).
    expect(note()?.textContent).toContain("The folder “\uFFFD” above this item");
    expect(note()?.textContent).toContain("Rename “\uFFFD” to valid text");
    expect(item("copy-path")?.getAttribute("data-disabled")).not.toBeNull();
    expect(item("copy")?.getAttribute("data-disabled")).toBeNull();
  });

  it("leaves a real name with U+FFFD alone when it is not flagged", async () => {
    await renderMenu(base);
    expect(note()).toBeNull();
    for (const id of ADDRESSING) {
      expect(item(id)?.getAttribute("data-disabled"), id).toBeNull();
    }
  });

  it("tells a screen reader the name is not valid text", () => {
    expect(fileRowAccessibleName({ ...base, undecodableName: true })).toBe(
      "caf�.txt, file, Name is not valid text"
    );
    expect(fileRowAccessibleName(base)).toBe("caf�.txt, file");
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { flushAsync } from "@/test/flushAsync";
import type { FileEntry } from "@/types/connection";
import type { RemoteFolderListing } from "./browseRemoteFiles";
import { RemoteDesktopUploadFolderDialog } from "./RemoteDesktopUploadFolderDialog";

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function folder(path: string, name: string, extra: Partial<FileEntry> = {}): FileEntry {
  return {
    name,
    path: `${path}/${name}`,
    isDirectory: true,
    size: 0,
    modified: "",
    permissions: null,
    writable: null,
    ...extra,
  };
}

function listing(path: string): RemoteFolderListing {
  return {
    path,
    folders: [
      folder(path, "inbox"),
      folder(path, "shared", { isSymlink: true, symlinkTarget: "/srv" }),
    ],
  };
}

function render(listFolders: (dir: string) => Promise<RemoteFolderListing>) {
  const onSubmit = vi.fn();
  act(() => {
    root.render(
      withTooltip(
        <RemoteDesktopUploadFolderDialog
          open
          host="tiger-box"
          defaultDir="/home/arne/Desktop"
          listFolders={listFolders}
          onSubmit={onSubmit}
          onCancel={vi.fn()}
        />
      )
    );
  });
  return { onSubmit };
}

const submit = () => q("remote-desktop-upload-folder-submit") as HTMLButtonElement;

function type(value: string) {
  const input = q("remote-desktop-upload-folder-input") as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("RemoteDesktopUploadFolderDialog (#8479)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("draws Up with the file browser's upFolder glyph and words", async () => {
    render((dir) => Promise.resolve(listing(dir)));
    await flushAsync();
    const up = q("remote-desktop-folder-picker-up");
    expect(up?.querySelector("svg")?.classList.contains("lucide-corner-left-up")).toBe(true);
    expect(up?.querySelector(".lucide-arrow-up")).toBeNull();
    expect(up?.textContent).toBe("Go up one folder");
  });

  it("draws folders with the file list's rows and cells", async () => {
    render((dir) => Promise.resolve(listing(dir)));
    await flushAsync();
    const rows = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="remote-desktop-folder-picker-entry"]'
      ),
    ];
    expect(rows.map((r) => r.getAttribute("aria-label"))).toEqual([
      "inbox, folder",
      "shared, symbolic link to a folder, target /srv",
    ]);
    for (const row of rows) {
      expect(row.classList.contains("file-list__option")).toBe(true);
      expect(row.parentElement?.classList.contains("file-list__row")).toBe(true);
      expect(row.querySelector(".file-browser__name")).not.toBeNull();
    }
    // A symlinked folder keeps the file browser's symlink glyph.
    expect(rows[1].querySelector(".file-browser__icon--symlink")).not.toBeNull();
  });

  it("explains a failed listing in plain words and lists again on Retry", async () => {
    const list = vi
      .fn<(dir: string) => Promise<RemoteFolderListing>>()
      .mockRejectedValueOnce(new Error("Permission denied"))
      .mockImplementation((dir) => Promise.resolve(listing(dir)));
    render(list);
    await flushAsync();
    const error = q("remote-desktop-folder-picker-error");
    expect(error?.getAttribute("role")).toBe("alert");
    // It names the folder it tried (#8804).
    expect(error?.textContent).toContain("Couldn't open “Desktop”");
    // The folder could not be read: nothing to choose files for.
    expect(submit().disabled).toBe(true);
    // Nothing to go back to, so Retry is the one action.
    expect(q("remote-desktop-folder-picker-error-dismiss")).toBeNull();

    await act(async () => q("remote-desktop-folder-picker-error-retry")?.click());
    await flushAsync();
    expect(list).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenLastCalledWith("/home/arne/Desktop");
    expect(q("remote-desktop-folder-picker-error")).toBeNull();
    expect(submit().disabled).toBe(false);
  });

  it("keeps Choose files… off while the folder lists", async () => {
    let resolve: (l: RemoteFolderListing) => void = () => {};
    render(() => new Promise((r) => (resolve = r)));
    expect(submit().disabled).toBe(true);
    await act(async () => resolve(listing("/home/arne/Desktop")));
    expect(submit().disabled).toBe(false);
  });

  it("lists a typed folder before confirming it, and never confirms one that fails", async () => {
    const list = vi.fn((dir: string) =>
      dir === "/nope"
        ? Promise.reject(new Error("No such file or directory"))
        : Promise.resolve(listing(dir.replace(/^~/, "/home/arne")))
    );
    const { onSubmit } = render(list);
    await flushAsync();

    type("/nope");
    act(() => submit().click());
    await flushAsync();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(q("remote-desktop-folder-picker-error")).not.toBeNull();
    expect(submit().disabled).toBe(true);

    // Another folder can be typed and is checked, then confirmed resolved.
    type("~/inbox");
    expect(submit().disabled).toBe(false);
    act(() => submit().click());
    await flushAsync();
    expect(onSubmit).toHaveBeenCalledWith("/home/arne/inbox");
  });
});

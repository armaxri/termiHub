/**
 * Move to… / Copy to… lets the user pick the destination (#10184): the
 * current folder's sub-folders and Up, the host's file bookmarks and the
 * recent destinations, under the path field. Move is off, with its reason
 * shown, while the destination is the folder the items are already in.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { installMemoryStorage } from "@/test/memoryStorage";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MoveToDialog, type MoveToRequest } from "./MoveToDialog";
import type { FileEntry } from "@/types/connection";
import { flushAsync } from "@/test/flushAsync";
import { withTooltip } from "@/test/tooltip";
import { useFileBookmarksStore } from "@/store/fileBookmarksStore";
import { MOVE_DESTINATIONS_KEY, rememberMoveDestination } from "@/hooks/moveDestinations";

let container: HTMLDivElement;
let root: Root;

const SCOPE = "connection:build";
const CWD = "/srv/app";

function entry(name: string, isDirectory = false, dir = CWD): FileEntry {
  return {
    name,
    path: `${dir}/${name}`,
    isDirectory,
    size: 0,
    modified: "",
    permissions: null,
    writable: null,
  } as FileEntry;
}

/** The listing the browser already shows: two folders, a file, and the moved folder. */
const LISTING = [
  entry("releases", true),
  entry("logs", true),
  entry("a.txt"),
  entry("moving", true),
];

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const all = (testId: string) =>
  Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`));
const input = () => q("move-to-destination") as HTMLInputElement;
const submitButton = () => q("move-to-submit") as HTMLButtonElement;

function typeInto(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function render(
  request: MoveToRequest,
  listFolders = vi.fn((dir: string) =>
    Promise.resolve([entry("deep", true, dir), entry("f.txt", false, dir)])
  )
) {
  const onSubmit = vi.fn();
  const onClose = vi.fn();
  act(() => {
    root.render(
      withTooltip(
        <MoveToDialog
          request={request}
          currentPath={CWD}
          folders={LISTING}
          listFolders={listFolders}
          bookmarkScope={SCOPE}
          onSubmit={onSubmit}
          onClose={onClose}
        />
      )
    );
  });
  return { onSubmit, onClose, listFolders };
}

const moveRequest = (entries: FileEntry[] = [entry("moving", true)]): MoveToRequest => ({
  entries,
  operation: "move",
});

const names = (testId: string) => all(testId).map((el) => el.textContent?.trim());

describe("MoveToDialog — pick a destination (#10184)", () => {
  beforeEach(() => {
    installMemoryStorage();
    useFileBookmarksStore.setState({
      loaded: true,
      bookmarks: [
        { id: "b1", scope: SCOPE, path: "/var/www", name: "www", createdAt: "" },
        { id: "b2", scope: "connection:other", path: "/elsewhere", name: "other", createdAt: "" },
      ],
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("lists Up and the current folder's sub-folders, without files or the moved items", () => {
    render(moveRequest());
    expect(q("move-to-folder-up")).not.toBeNull();
    expect(names("move-to-folder-entry")).toEqual(["logs", "releases"]);
  });

  it("lists the host's bookmarks only, and the recent destinations of this host", () => {
    rememberMoveDestination(SCOPE, "/srv/backup");
    rememberMoveDestination("connection:other", "/nope");
    render(moveRequest());
    expect(names("move-to-bookmark")).toEqual(["www"]);
    expect(names("move-to-recent")).toEqual(["/srv/backup"]);
  });

  it("a click on a folder fills the field; Enter on it moves there", async () => {
    const { onSubmit } = render(moveRequest());
    const releases = all("move-to-folder-entry").find((el) =>
      el.textContent?.includes("releases")
    )!;
    act(() => releases.click());
    expect(input().value).toBe("/srv/app/releases");
    await act(async () => {
      releases.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onSubmit).toHaveBeenCalledWith(expect.anything(), "/srv/app/releases");
  });

  it("a click on a bookmark fills the field with its folder", () => {
    render(moveRequest());
    act(() => q("move-to-bookmark")!.click());
    expect(input().value).toBe("/var/www");
  });

  it("a double-click opens a folder: its sub-folders are listed and the field names it", async () => {
    const { listFolders } = render(moveRequest());
    const logs = all("move-to-folder-entry").find((el) => el.textContent?.includes("logs"))!;
    await act(async () => {
      logs.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await flushAsync();
    expect(listFolders).toHaveBeenCalledWith("/srv/app/logs");
    expect(input().value).toBe("/srv/app/logs");
    expect(names("move-to-folder-entry")).toEqual(["deep"]);
  });

  it("Up lists the parent folder and names it in the field", async () => {
    const { listFolders } = render(moveRequest());
    await act(async () => q("move-to-folder-up")!.click());
    await flushAsync();
    expect(listFolders).toHaveBeenCalledWith("/srv");
    expect(input().value).toBe("/srv");
  });

  it("is off, with the reason shown, while the destination is the items' own folder", async () => {
    const { onSubmit } = render(moveRequest());
    expect(input().value).toBe(CWD);
    const reason = q("move-to-same-folder");
    expect(reason?.textContent).toContain("The items are already in this folder");
    expect(submitButton().getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await act(async () => submitButton().click());
    expect(onSubmit).not.toHaveBeenCalled();

    typeInto("releases");
    expect(q("move-to-same-folder")).toBeNull();
    expect(submitButton().getAttribute("aria-disabled")).not.toBe("true");
  });

  it("says 'already in this folder' for one item too, and a trailing slash still counts", () => {
    render(moveRequest([entry("a.txt")]));
    typeInto(`${CWD}/`);
    expect(q("move-to-same-folder")?.textContent).toContain("already in this folder");
  });

  it("Copy is off on the items' own folder as well", () => {
    render({ entries: [entry("a.txt")], operation: "copy" });
    expect(submitButton().textContent).toBe("Copy");
    expect(q("move-to-same-folder")).not.toBeNull();
  });

  it("remembers a destination it moved to as recent for this host", async () => {
    render(moveRequest());
    typeInto("/srv/archive");
    await act(async () => submitButton().click());
    const stored = JSON.parse(window.localStorage.getItem(MOVE_DESTINATIONS_KEY) ?? "{}");
    expect(stored[SCOPE]).toEqual(["/srv/archive"]);
  });
});

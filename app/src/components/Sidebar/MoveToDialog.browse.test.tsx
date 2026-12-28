/**
 * Copy to… / Move to… on this computer's files offers Browse… (#9876): the
 * OS folder picker fills the destination field, so the local row menu needs no
 * second "Save a copy…" row to pick a folder with the OS dialog.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { MoveToDialog, type MoveToRequest } from "./MoveToDialog";
import type { FileEntry } from "@/types/connection";

const openMock = vi.fn(
  (_options: unknown): Promise<string | string[] | null> => Promise.resolve("/Users/me/Backups")
);
vi.mock("@/services/nativeDialog", () => ({
  open: (options: unknown) => openMock(options),
}));

let container: HTMLDivElement;
let root: Root;

const entry = { name: "a.txt", path: "/home/me/a.txt", isDirectory: false } as FileEntry;
const request: MoveToRequest = { entries: [entry], operation: "copy" };

const query = (testId: string) =>
  document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
const input = () => query("move-to-destination") as HTMLInputElement;

function render(browse: boolean) {
  const onSubmit = vi.fn();
  act(() => {
    root.render(
      <MoveToDialog
        request={request}
        currentPath="/home/me"
        browse={browse}
        onSubmit={onSubmit}
        onClose={vi.fn()}
      />
    );
  });
  return onSubmit;
}

async function browse() {
  await act(async () => {
    query("move-to-browse")?.click();
  });
}

describe("MoveToDialog — Browse… for a local destination (#9876)", () => {
  beforeEach(() => {
    openMock.mockClear();
    openMock.mockImplementation(() => Promise.resolve("/Users/me/Backups"));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("fills the field with the folder the OS picker returns, then copies there", async () => {
    const onSubmit = render(true);
    expect(query("move-to-browse")?.textContent).toBe("Browse…");
    await browse();
    expect(openMock).toHaveBeenCalledWith(
      expect.objectContaining({ directory: true, multiple: false, defaultPath: "/home/me" })
    );
    expect(input().value).toBe("/Users/me/Backups");
    await act(async () => {
      query("move-to-submit")?.click();
    });
    expect(onSubmit).toHaveBeenCalledWith(request, "/Users/me/Backups");
  });

  it("keeps the typed destination when the picker is cancelled", async () => {
    openMock.mockImplementation(() => Promise.resolve(null));
    render(true);
    await browse();
    expect(input().value).toBe("/home/me");
  });

  it("offers no Browse… where the OS picker cannot reach the files", () => {
    render(false);
    expect(query("move-to-browse")).toBeNull();
  });
});

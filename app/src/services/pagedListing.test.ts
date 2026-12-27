/**
 * Folders over the 50,000 entries one listing carries (#7747): the session
 * listing helpers follow every page, and a folder copy walks the whole folder.
 *
 * The backend refuses such a folder as `too_large` on the whole-folder
 * `session_list_files` and answers it page by page on
 * `session_list_files_page`, each page naming the cursor of the next.
 */
import type { ToastProgress } from "@/components/ui/Toast/toast";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeBackend } from "@/test/fakeBackend";
import type { FileEntry, FileListPage } from "@/types/connection";

// The copy engine's feedback and toasts are not under test here.
vi.mock("@/hooks/transferFeedback", () => ({
  seedTransferQueueRow: vi.fn(),
  runMaybeTrackedTransfer: vi.fn(async (_label: string, action: () => Promise<boolean>) => {
    await action();
    return true;
  }),
}));
const ui = vi.hoisted(() => ({
  toast: { failure: vi.fn(), progress: vi.fn((spec: ToastProgress) => spec.id), dismiss: vi.fn() },
}));
vi.mock("@/components/ui", () => ui);

import { sessionListAllPages, sessionListFiles, sessionListFirstPage } from "./api";
import { copyPaneEntry } from "./paneTransfer";

const TOO_LARGE = { code: "too_large", message: "folder too large to list", details: null };

function file(dir: string, name: string): FileEntry {
  return {
    name,
    path: `${dir}/${name}`,
    isDirectory: false,
    size: 1,
    modified: "",
    permissions: null,
    writable: null,
    isSymlink: false,
    symlinkTarget: null,
  };
}

/** A folder of `count` files named `f0`, `f1`, … */
function folder(dir: string, count: number): FileEntry[] {
  return Array.from({ length: count }, (_, i) => file(dir, `f${i}`));
}

/** The page at `cursor` of `all`, `pageSize` entries long, as the backend cuts it. */
function pageOf(all: FileEntry[], cursor: string | null, pageSize: number): FileListPage {
  const offset = cursor === null ? 0 : Number(cursor);
  const end = offset + pageSize;
  return {
    entries: all.slice(offset, end),
    nextCursor: end < all.length ? String(end) : null,
  };
}

/** A backend that holds `all` at `dir`, too large for one listing, in pages of `pageSize`. */
function hugeFolderBackend(dir: string, all: FileEntry[], pageSize: number) {
  return fakeBackend({
    session_list_files: () => Promise.reject(TOO_LARGE),
    session_list_files_page: ({ path, cursor }) => {
      expect(path).toBe(dir);
      return pageOf(all, cursor, pageSize);
    },
  });
}

describe("session listing helpers", () => {
  it("lists a folder one listing carries with one whole-folder call", async () => {
    const small = folder("/d", 3);
    const backend = fakeBackend({ session_list_files: () => small });
    await expect(sessionListFiles("s1", "/d")).resolves.toEqual(small);
    await expect(sessionListFirstPage("s1", "/d")).resolves.toEqual({
      entries: small,
      nextCursor: null,
    });
    expect(backend.callsTo("session_list_files_page")).toEqual([]);
  });

  it("lists a folder over the bound in full by following every cursor", async () => {
    const all = folder("/huge", 120_000);
    const backend = hugeFolderBackend("/huge", all, 50_000);
    const listed = await sessionListFiles("s1", "/huge");
    expect(listed).toHaveLength(120_000);
    expect(listed.map((e) => e.name)).toEqual(all.map((e) => e.name));
    expect(backend.callsTo("session_list_files_page").map((a) => a.cursor)).toEqual([
      null,
      "50000",
      "100000",
    ]);
  });

  it("gives the file browser only the first page of a folder over the bound", async () => {
    const all = folder("/huge", 120_000);
    hugeFolderBackend("/huge", all, 50_000);
    const first = await sessionListFirstPage("s1", "/huge");
    expect(first.entries).toHaveLength(50_000);
    expect(first.nextCursor).toBe("50000");
  });

  it("tells the caller the size of each page as it arrives (#7807)", async () => {
    hugeFolderBackend("/huge", folder("/huge", 120_000), 50_000);
    const pages: number[] = [];
    await sessionListFiles("s1", "/huge", (n) => pages.push(n));
    expect(pages).toEqual([50_000, 50_000, 20_000]);
  });

  it("tells the caller the size of a whole-folder listing", async () => {
    fakeBackend({ session_list_files: () => folder("/d", 3) });
    const pages: number[] = [];
    await sessionListFiles("s1", "/d", (n) => pages.push(n));
    expect(pages).toEqual([3]);
  });

  it("refuses a peer that repeats a page instead of looping forever", async () => {
    fakeBackend({
      session_list_files_page: () => ({ entries: folder("/d", 1), nextCursor: "1" }),
    });
    await expect(sessionListAllPages("s1", "/d")).rejects.toThrow(/repeated a page/);
  });

  it("passes any other listing failure on without paging", async () => {
    const denied = { code: "permission_denied", message: "denied", details: null };
    const backend = fakeBackend({ session_list_files: () => Promise.reject(denied) });
    await expect(sessionListFiles("s1", "/d")).rejects.toBe(denied);
    await expect(sessionListFirstPage("s1", "/d")).rejects.toBe(denied);
    expect(backend.callsTo("session_list_files_page")).toEqual([]);
  });
});

describe("a folder copy walks every page (#7747)", () => {
  it("downloads every file of a remote folder over the listing bound", async () => {
    const all = folder("/r/huge", 7);
    const backend = hugeFolderBackend("/r/huge", all, 3);
    backend.handle({
      local_mkdir: () => undefined,
      session_download_to_local_file: () => undefined,
    });
    const huge: FileEntry = { ...file("/r", "huge"), isDirectory: true };

    await copyPaneEntry("remote", huge, "/l", { sessionId: "s1", queueCapable: false });

    expect(backend.callsTo("session_list_files_page").map((a) => a.cursor)).toEqual([
      null,
      "3",
      "6",
    ]);
    expect(backend.callsTo("session_download_to_local_file").map((a) => a.localPath)).toEqual(
      all.map((e) => `/l/huge/${e.name}`)
    );
  });
});

describe("a folder copy walks past 100,000 entries (#7807)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const remote = { sessionId: "s1", queueCapable: false };

  it("downloads every file of a 120,000-entry remote folder and reports progress", async () => {
    const all = folder("/r/huge", 120_000);
    const backend = hugeFolderBackend("/r/huge", all, 50_000);
    backend.handle({
      local_mkdir: () => undefined,
      session_download_to_local_file: () => undefined,
    });
    const huge: FileEntry = { ...file("/r", "huge"), isDirectory: true };

    await copyPaneEntry("remote", huge, "/l", remote);

    const downloads = backend.callsTo("session_download_to_local_file");
    expect(downloads).toHaveLength(120_000);
    expect(downloads[119_999].localPath).toBe("/l/huge/f119999");
    // The walk showed how far it got, then closed its toast.
    expect(ui.toast.progress).toHaveBeenCalled();
    const progress = ui.toast.progress.mock.calls;
    expect(progress[progress.length - 1][0].title).toContain("120,000");
    expect(ui.toast.dismiss).toHaveBeenCalledTimes(1);
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });

  it("stops a peer that pages on without end at the entry bound", async () => {
    const page = folder("/r/endless", 50_000);
    const backend = fakeBackend({
      session_list_files: () => Promise.reject(TOO_LARGE),
      session_list_files_page: ({ cursor }) => ({
        entries: page,
        nextCursor: String(Number(cursor ?? 0) + 1),
      }),
      local_mkdir: () => undefined,
      session_download_to_local_file: () => undefined,
    });
    const endless: FileEntry = { ...file("/r", "endless"), isDirectory: true };

    await expect(copyPaneEntry("remote", endless, "/l", remote)).rejects.toThrow(
      /more than 1,000,000 items/
    );
    // 20 pages reach the bound exactly; the 21st passes it, and no more is asked for.
    expect(backend.callsTo("session_list_files_page")).toHaveLength(21);
    expect(backend.callsTo("session_download_to_local_file")).toHaveLength(0);
    expect(ui.toast.dismiss).toHaveBeenCalledTimes(1);
  });
});

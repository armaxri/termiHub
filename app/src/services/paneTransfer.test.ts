/**
 * Dual-pane transfer engine (#3558): local ↔ remote copies run
 * through the transfer queue when the session supports it (seeding a queue row
 * per file) and fall back to a backend byte copy otherwise; folders are
 * recreated and copied recursively.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { FileEntry } from "@/types/connection";
import type { LogEntry } from "@/types/terminal";
import { onFrontendLog } from "@/utils/frontendLog";

const api = vi.hoisted(() => ({
  sessionUpload: vi.fn(),
  sessionDownload: vi.fn(),
  sessionUploadLocalFile: vi.fn(),
  sessionDownloadToLocalFile: vi.fn(),
  sessionMkdir: vi.fn(),
  sessionListFiles: vi.fn(),
  localMkdir: vi.fn(),
  localListDir: vi.fn(),
  sessionSupportsTransferQueue: vi.fn(),
  sessionKeepsRawNames: vi.fn(async () => false),
  sessionCreateSymlink: vi.fn(),
  localCreateSymlink: vi.fn(),
  folderPasteBegin: vi.fn(async () => "paste-1"),
  folderPasteEnd: vi.fn(async () => undefined),
  folderPasteLinkTransfer: vi.fn(async () => undefined),
}));
vi.mock("@/services/api", () => api);
vi.mock("@/store/layoutSelectors", () => ({ getAllTabsAcrossGroupTrees: () => [] }));

// The engine never touches the fs plugin: a byte-based leg is copied by the
// backend (#3115). Any import of it here would fail at runtime under the
// capability, so the mock throws to prove it is not reached.
vi.mock("@tauri-apps/plugin-fs", () => {
  throw new Error("paneTransfer must not use the fs plugin (#3115)");
});

const feedback = vi.hoisted(() => ({
  seedTransferQueueRow: vi.fn(),
  runMaybeTrackedTransfer: vi.fn(async (_label: string, action: () => Promise<boolean>) => {
    try {
      await action();
      return true;
    } catch {
      return false;
    }
  }),
}));
vi.mock("@/hooks/transferFeedback", () => feedback);
// The batch's interruption is covered in paneTransfer.batch.test.ts: here it
// stops at the first failure.
vi.mock("@/hooks/transferBatch", () => ({
  copyBatchWords: (destination: string) => ({ destination }),
  runTransferBatch: async (items: { run: () => Promise<boolean> }[]) => {
    for (const item of items) {
      try {
        await item.run();
      } catch {
        return false;
      }
    }
    return true;
  },
}));

const platform = vi.hoisted(() => ({ windows: false, mac: false }));
vi.mock("@/utils/platform", () => ({
  isWindows: () => platform.windows,
  isMac: () => platform.mac,
}));

const ui = vi.hoisted(() => ({ toast: { failure: vi.fn() } }));
vi.mock("@/components/ui", () => ui);

import {
  copyBetweenPanes,
  copyPaneEntry,
  copyPaneFolder,
  downloadToLocal,
  probePaneRemote,
  startQueuedDownload,
  uploadLocalFile,
} from "./paneTransfer";

function file(path: string): FileEntry {
  const name = path.split("/").pop()!;
  return { name, path, isDirectory: false, size: 1, modified: "" } as FileEntry;
}
function dir(path: string): FileEntry {
  return { ...file(path), isDirectory: true };
}

const queued = { sessionId: "s1", queueCapable: true };
const byteBased = { sessionId: "s1", queueCapable: false };

beforeEach(() => {
  vi.clearAllMocks();
  api.sessionUpload.mockImplementation(async (_s, _l, _r, _o, onRegistered) => {
    onRegistered?.("t-up");
    return 1;
  });
  api.sessionDownload.mockImplementation(async (_s, _r, _l, _o, onRegistered) => {
    onRegistered?.("t-down");
    return 1;
  });
});

describe("copyBetweenPanes", () => {
  it("uploads a local file through the transfer queue and seeds its row", async () => {
    const ok = await copyBetweenPanes({
      from: "local",
      entries: [file("/home/me/a.txt")],
      destDir: "/srv",
      remote: queued,
    });
    expect(ok).toBe(true);
    expect(api.sessionUpload).toHaveBeenCalledWith(
      "s1",
      "/home/me/a.txt",
      "/srv/a.txt",
      false,
      expect.any(Function)
    );
    expect(feedback.seedTransferQueueRow).toHaveBeenCalledWith({
      transferId: "t-up",
      sessionId: "s1",
      direction: "upload",
      remotePath: "/srv/a.txt",
    });
  });

  it("downloads a remote file through the transfer queue", async () => {
    await copyBetweenPanes({
      from: "remote",
      entries: [file("/srv/b.log")],
      destDir: "C:\\Users\\me",
      remote: queued,
    });
    expect(api.sessionDownload).toHaveBeenCalledWith(
      "s1",
      "/srv/b.log",
      "C:/Users/me/b.log",
      false,
      expect.any(Function)
    );
    expect(feedback.seedTransferQueueRow).toHaveBeenCalledWith(
      expect.objectContaining({ direction: "download", remotePath: "/srv/b.log" })
    );
  });

  it("falls back to a backend byte copy when the session has no transfer queue", async () => {
    await copyBetweenPanes({
      from: "local",
      entries: [file("/l/a")],
      destDir: "/r",
      remote: byteBased,
    });
    expect(api.sessionUploadLocalFile).toHaveBeenCalledWith("s1", "/l/a", "/r/a", false);
    await copyBetweenPanes({
      from: "remote",
      entries: [file("/r/b")],
      destDir: "/l",
      remote: byteBased,
    });
    expect(api.sessionDownloadToLocalFile).toHaveBeenCalledWith("s1", "/r/b", "/l/b", false);
    expect(api.sessionUpload).not.toHaveBeenCalled();
    expect(api.sessionDownload).not.toHaveBeenCalled();
  });

  it("recreates a local folder remotely and copies its tree", async () => {
    api.localListDir.mockImplementation(async (path: string) =>
      path === "/l/proj" ? [file("/l/proj/x"), dir("/l/proj/sub")] : [file("/l/proj/sub/y")]
    );
    await copyBetweenPanes({
      from: "local",
      entries: [dir("/l/proj")],
      destDir: "/r",
      remote: queued,
    });
    expect(api.sessionMkdir.mock.calls.map((c) => c[1])).toEqual(["/r/proj", "/r/proj/sub"]);
    expect(api.sessionUpload.mock.calls.map((c) => c[2])).toEqual(["/r/proj/x", "/r/proj/sub/y"]);
  });

  it("recreates a remote folder locally and copies its tree", async () => {
    api.sessionListFiles.mockResolvedValue([file("/r/proj/x")]);
    await copyBetweenPanes({
      from: "remote",
      entries: [dir("/r/proj")],
      destDir: "/l",
      remote: queued,
    });
    expect(api.localMkdir).toHaveBeenCalledWith("/l/proj");
    expect(api.sessionDownload.mock.calls.map((c) => c[2])).toEqual(["/l/proj/x"]);
  });

  it("merges into a folder that already exists at the destination", async () => {
    api.sessionMkdir.mockRejectedValue(new Error("exists"));
    api.sessionListFiles.mockResolvedValue([]);
    api.localListDir.mockResolvedValue([file("/l/proj/x")]);
    const ok = await copyBetweenPanes({
      from: "local",
      entries: [dir("/l/proj")],
      destDir: "/r",
      remote: queued,
    });
    expect(ok).toBe(true);
    expect(api.sessionUpload).toHaveBeenCalledTimes(1);
  });

  it("hands a failed entry to the shared batch, which stops this run", async () => {
    api.sessionUpload.mockRejectedValueOnce(new Error("denied"));
    const ok = await copyBetweenPanes({
      from: "local",
      entries: [file("/l/a"), file("/l/b")],
      destDir: "/r",
      remote: queued,
    });
    expect(ok).toBe(false);
    expect(api.sessionUpload).toHaveBeenCalledTimes(1);
  });
});

describe("shared per-leg helpers (#3563)", () => {
  it("uploadLocalFile seeds the queue row and hands the transfer id on", async () => {
    const onRegistered = vi.fn();
    const tracked = await uploadLocalFile(queued, "/l/a", "/r/a", false, onRegistered);
    expect(tracked).toBe(true);
    expect(feedback.seedTransferQueueRow).toHaveBeenCalledWith({
      transferId: "t-up",
      sessionId: "s1",
      direction: "upload",
      remotePath: "/r/a",
    });
    expect(onRegistered).toHaveBeenCalledWith("t-up");
  });

  it("uploadLocalFile falls back to a backend byte copy and reports it untracked", async () => {
    const tracked = await uploadLocalFile(byteBased, "/l/a", "/r/a", false);
    expect(tracked).toBe(false);
    expect(api.sessionUploadLocalFile).toHaveBeenCalledWith("s1", "/l/a", "/r/a", false);
  });

  it("downloadToLocal seeds a download row on a queue-capable session", async () => {
    const tracked = await downloadToLocal(queued, "/r/b", "/l/b", false);
    expect(tracked).toBe(true);
    expect(feedback.seedTransferQueueRow).toHaveBeenCalledWith({
      transferId: "t-down",
      sessionId: "s1",
      direction: "download",
      remotePath: "/r/b",
      localPath: "/l/b",
    });
  });

  it("startQueuedDownload seeds a download row and hands the id to the caller", async () => {
    const onRegistered = vi.fn();
    await expect(startQueuedDownload("s1", "/r/x", "/stage/x", false, onRegistered)).resolves.toBe(
      1
    );
    expect(api.sessionDownload).toHaveBeenCalledWith(
      "s1",
      "/r/x",
      "/stage/x",
      false,
      expect.any(Function)
    );
    expect(feedback.seedTransferQueueRow).toHaveBeenCalledWith({
      transferId: "t-down",
      sessionId: "s1",
      direction: "download",
      remotePath: "/r/x",
      localPath: "/stage/x",
    });
    expect(onRegistered).toHaveBeenCalledWith("t-down");
  });

  it("startQueuedDownload leaves the destination off a row the user never placed (#5834)", async () => {
    await startQueuedDownload("s1", "/r/x", "/stage/x", true, undefined, false);
    expect(feedback.seedTransferQueueRow).toHaveBeenCalledWith({
      transferId: "t-down",
      sessionId: "s1",
      direction: "download",
      remotePath: "/r/x",
    });
  });

  it("fails a folder copy whose source is too large to list (#7724)", async () => {
    const tooLarge = { code: "too_large", message: "folder too large to list", details: null };
    api.sessionListFiles.mockRejectedValue(tooLarge);
    await expect(copyPaneEntry("remote", dir("/r/huge"), "/l", queued)).rejects.toBe(tooLarge);
    expect(api.sessionDownload).not.toHaveBeenCalled();
  });

  it("fails a continued paste whose destination is too large to list (#7724)", async () => {
    const tooLarge = { code: "too_large", message: "folder too large to list", details: null };
    api.localListDir.mockImplementation(async (path: string) => {
      if (path === "/l/huge") throw tooLarge;
      return [];
    });
    api.localMkdir.mockRejectedValue({ code: "already_exists", message: "/l/huge", details: null });
    api.sessionListFiles.mockResolvedValue([file("/r/huge/x")]);
    await expect(
      copyPaneEntry("remote", dir("/r/huge"), "/l", queued, { continueExisting: true })
    ).rejects.toBe(tooLarge);
    expect(api.sessionDownload).not.toHaveBeenCalled();
  });

  it("copyPaneEntry copies one entry without its own toast", async () => {
    const tracked = await copyPaneEntry("remote", file("/r/c"), "/l", queued);
    expect(tracked).toBe(true);
    expect(api.sessionDownload.mock.calls.map((c) => c[2])).toEqual(["/l/c"]);
    expect(feedback.runMaybeTrackedTransfer).not.toHaveBeenCalled();
  });

  it("probePaneRemote reads the queue capability, a failed probe meaning byte-based", async () => {
    api.sessionSupportsTransferQueue.mockResolvedValueOnce(true);
    expect(await probePaneRemote("s9")).toEqual({
      sessionId: "s9",
      queueCapable: true,
      rawNames: false,
    });
    api.sessionSupportsTransferQueue.mockRejectedValueOnce(new Error("gone"));
    api.sessionKeepsRawNames.mockRejectedValueOnce(new Error("old"));
    const entries: LogEntry[] = [];
    const unsubscribe = onFrontendLog((e) => entries.push(e));
    expect(await probePaneRemote("s9")).toEqual({
      sessionId: "s9",
      queueCapable: false,
      rawNames: false,
    });
    unsubscribe();
    // The byte-based fallback leaves a trace (#4520).
    expect(entries.map((e) => e.message)).toContain(
      "Failed to probe transfer-queue support of session s9: gone"
    );
  });
});

/** A listing row named `name` (any string) inside `parent`. */
function named(parent: string, name: string, isDirectory = false): FileEntry {
  return { name, path: `${parent}/${name}`, isDirectory, size: 1, modified: "" } as FileEntry;
}

describe("remote names that are not one safe path component (#7293)", () => {
  beforeEach(() => {
    platform.windows = false;
  });

  it("skips and reports hostile names in a copied folder, writing only safe ones", async () => {
    api.sessionListFiles.mockImplementation(async (_s: string, path: string) =>
      path === "/r/proj"
        ? [
            named(path, "../../.zshrc"),
            named(path, "..\\..\\AppData\\Startup\\x.bat"),
            named(path, "a/b"),
            named(path, ".."),
            named(path, "evil/..", true),
            named(path, "line\nbreak"),
            named(path, "ok.txt"),
          ]
        : []
    );
    const ok = await copyBetweenPanes({
      from: "remote",
      entries: [dir("/r/proj")],
      destDir: "/l",
      remote: queued,
    });
    expect(ok).toBe(true);
    expect(api.localMkdir.mock.calls.map((c) => c[0])).toEqual(["/l/proj"]);
    expect(api.sessionDownload.mock.calls.map((c) => c[2])).toEqual(["/l/proj/ok.txt"]);
    expect(ui.toast.failure).toHaveBeenCalledTimes(1);
    const report = ui.toast.failure.mock.calls[0][0];
    expect(report.title).toBe("Couldn't copy 6 items");
    expect(report.details).toHaveLength(6);
    expect(report.details[0]).toBe("/r/proj/../../.zshrc: the name contains a path separator");
  });

  it("refuses a hostile top-level entry instead of writing it", async () => {
    const ok = await copyBetweenPanes({
      from: "remote",
      entries: [named("/r", "..\\evil.bat")],
      destDir: "/l",
      remote: byteBased,
    });
    expect(ok).toBe(false);
    expect(api.sessionDownloadToLocalFile).not.toHaveBeenCalled();
    expect(api.sessionDownload).not.toHaveBeenCalled();
  });

  it("applies the Windows rules only on a Windows client", async () => {
    const listing = async (_s: string, path: string) =>
      path === "/r/w" ? [named(path, "CON"), named(path, "report."), named(path, "x.txt")] : [];
    api.sessionListFiles.mockImplementation(listing);
    await copyPaneEntry("remote", dir("/r/w"), "/l", queued);
    expect(api.sessionDownload.mock.calls.map((c) => c[2])).toEqual([
      "/l/w/CON",
      "/l/w/report.",
      "/l/w/x.txt",
    ]);
    expect(ui.toast.failure).not.toHaveBeenCalled();

    vi.clearAllMocks();
    platform.windows = true;
    api.sessionListFiles.mockImplementation(listing);
    await copyPaneEntry("remote", dir("/r/w"), "C:/l", queued);
    expect(api.sessionDownload.mock.calls.map((c) => c[2])).toEqual(["C:/l/w/x.txt"]);
    expect(ui.toast.failure.mock.calls[0][0].details).toEqual([
      "/r/w/CON: the name is reserved on Windows",
      "/r/w/report.: the name ends with a dot or a space",
    ]);
  });

  it("never checks local names on an upload", async () => {
    api.localListDir.mockResolvedValue([named("/l/up", "back\\slash")]);
    await copyPaneEntry("local", dir("/l/up"), "/r", queued);
    expect(api.sessionUpload.mock.calls.map((c) => c[2])).toEqual(["/r/up/back\\slash"]);
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });
});

/** A symbolic link to a folder, as the local and agent browsers list it. */
function folderLink(parent: string, name: string, target: string | null): FileEntry {
  return { ...named(parent, name, true), isSymlink: true, symlinkTarget: target };
}

describe("symbolic links to folders are never followed (#7723)", () => {
  beforeEach(() => {
    platform.windows = false;
    api.sessionCreateSymlink.mockResolvedValue(undefined);
    api.localCreateSymlink.mockResolvedValue(undefined);
  });

  it("does not upload what a link out of the chosen folder points at", async () => {
    api.localListDir.mockImplementation(async (path: string) =>
      path === "/home/me/proj"
        ? [folderLink(path, "home", "/home/me"), named(path, "a.txt")]
        : [named(path, ".ssh/id_ed25519")]
    );
    await copyPaneEntry("local", dir("/home/me/proj"), "/srv", queued);

    expect(api.localListDir.mock.calls.map((c) => c[0])).toEqual(["/home/me/proj"]);
    expect(api.sessionUpload.mock.calls.map((c) => c[2])).toEqual(["/srv/proj/a.txt"]);
    // The link itself is recreated where the session can hold one.
    expect(api.sessionCreateSymlink).toHaveBeenCalledWith("s1", "/home/me", "/srv/proj/home");
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });

  it("skips and reports a link the session cannot hold", async () => {
    api.sessionCreateSymlink.mockRejectedValue(new Error("not supported"));
    api.localListDir.mockImplementation(async (path: string) =>
      path === "/l/proj" ? [folderLink(path, "secrets", "../.ssh"), named(path, "a.txt")] : []
    );
    const ok = await copyBetweenPanes({
      from: "local",
      entries: [dir("/l/proj")],
      destDir: "/srv",
      remote: byteBased,
    });

    expect(ok).toBe(true);
    expect(api.localListDir.mock.calls.map((c) => c[0])).toEqual(["/l/proj"]);
    expect(api.sessionUploadLocalFile.mock.calls.map((c) => c[2])).toEqual(["/srv/proj/a.txt"]);
    expect(ui.toast.failure).toHaveBeenCalledTimes(1);
    const report = ui.toast.failure.mock.calls[0][0];
    expect(report.title).toContain("secrets");
    expect(report.details).toEqual(["/l/proj/secrets → ../.ssh"]);
  });

  it("ends a local upload through a `loop -> .` link", async () => {
    api.localListDir.mockImplementation(async (path: string) => [
      folderLink(path, "loop", "."),
      named(path, "f.txt"),
    ]);
    await copyPaneEntry("local", dir("/l/proj"), "/srv", queued);

    expect(api.localListDir).toHaveBeenCalledTimes(1);
    expect(api.sessionUpload.mock.calls.map((c) => c[2])).toEqual(["/srv/proj/f.txt"]);
    expect(api.sessionCreateSymlink).toHaveBeenCalledWith("s1", ".", "/srv/proj/loop");
  });

  it("does not follow a remote link to a folder on download, nor write it locally", async () => {
    api.sessionListFiles.mockImplementation(async (_s: string, path: string) =>
      path === "/r/proj" ? [folderLink(path, "root", "/"), named(path, "ok.txt")] : []
    );
    const ok = await copyBetweenPanes({
      from: "remote",
      entries: [dir("/r/proj")],
      destDir: "/l",
      remote: queued,
    });

    expect(ok).toBe(true);
    expect(api.sessionListFiles.mock.calls.map((c) => c[1])).toEqual(["/r/proj"]);
    expect(api.localMkdir.mock.calls.map((c) => c[0])).toEqual(["/l/proj"]);
    expect(api.sessionDownload.mock.calls.map((c) => c[2])).toEqual(["/l/proj/ok.txt"]);
    expect(api.localCreateSymlink).not.toHaveBeenCalled();
    expect(ui.toast.failure).toHaveBeenCalledTimes(1);
    expect(ui.toast.failure.mock.calls[0][0].details).toEqual(["/r/proj/root → /"]);
  });

  it("still copies regular nested folders in full", async () => {
    api.localListDir.mockImplementation(async (path: string) => {
      if (path === "/l/p") return [named(path, "a", true), named(path, "top.txt")];
      if (path === "/l/p/a") return [named(path, "b", true), named(path, "a.txt")];
      if (path === "/l/p/a/b") return [named(path, "b.txt")];
      return [];
    });
    await copyPaneEntry("local", dir("/l/p"), "/srv", queued);

    expect(api.sessionMkdir.mock.calls.map((c) => c[1])).toEqual([
      "/srv/p",
      "/srv/p/a",
      "/srv/p/a/b",
    ]);
    expect(api.sessionUpload.mock.calls.map((c) => c[2])).toEqual([
      "/srv/p/a/b/b.txt",
      "/srv/p/a/a.txt",
      "/srv/p/top.txt",
    ]);
    expect(api.sessionCreateSymlink).not.toHaveBeenCalled();
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });

  it("stops with a clear error at the depth bound when a loop is not reported as a link", async () => {
    // A backend that cannot tell links apart (FTP's MLSD) lists the loop as a
    // plain folder: the depth bound ends the walk.
    api.sessionListFiles.mockImplementation(async (_s: string, path: string) => [
      named(path, "loop", true),
    ]);
    await expect(copyPaneFolder("remote", "/r/proj", "/l/proj", byteBased)).rejects.toThrow(
      /nested deeper than 32 folders/
    );
    expect(api.sessionListFiles.mock.calls.length).toBeLessThanOrEqual(33);
  });
});

describe("names that collide on the destination (#7728)", () => {
  beforeEach(() => {
    platform.windows = false;
    platform.mac = false;
  });

  const siblings = async (_s: string, path: string) =>
    path === "/r/proj"
      ? [named(path, "a.txt"), named(path, "A.TXT"), named(path, "Makefile"), named(path, "b")]
      : [];

  it("skips and reports a sibling that differs only in case on a Mac", async () => {
    platform.mac = true;
    api.sessionListFiles.mockImplementation(siblings);
    const ok = await copyBetweenPanes({
      from: "remote",
      entries: [dir("/r/proj")],
      destDir: "/l",
      remote: queued,
    });
    expect(ok).toBe(true);
    // A.TXT would land on a.txt: it is not written, so a.txt is not overwritten.
    expect(api.sessionDownload.mock.calls.map((c) => c[2])).toEqual([
      "/l/proj/a.txt",
      "/l/proj/Makefile",
      "/l/proj/b",
    ]);
    expect(ui.toast.failure).toHaveBeenCalledTimes(1);
    const report = ui.toast.failure.mock.calls[0][0];
    expect(report.details).toEqual([
      "/r/proj/A.TXT: another item in the folder has the same name apart from case",
    ]);
  });

  it("folds names on Windows too", async () => {
    platform.windows = true;
    api.sessionListFiles.mockImplementation(siblings);
    await copyPaneEntry("remote", dir("/r/proj"), "C:/l", queued);
    expect(api.sessionDownload.mock.calls.map((c) => c[2])).toEqual([
      "C:/l/proj/a.txt",
      "C:/l/proj/Makefile",
      "C:/l/proj/b",
    ]);
  });

  it("copies both siblings onto a case-sensitive (Linux) destination", async () => {
    api.sessionListFiles.mockImplementation(siblings);
    await copyPaneEntry("remote", dir("/r/proj"), "/l", queued);
    expect(api.sessionDownload.mock.calls.map((c) => c[2])).toEqual([
      "/l/proj/a.txt",
      "/l/proj/A.TXT",
      "/l/proj/Makefile",
      "/l/proj/b",
    ]);
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });

  it("writes a confirmed replacement onto the spelling that is already there", async () => {
    platform.mac = true;
    const ok = await copyBetweenPanes({
      from: "remote",
      entries: [file("/r/Readme.md")],
      destDir: "/l",
      remote: queued,
      destNames: { "/r/Readme.md": "README.md" },
    });
    expect(ok).toBe(true);
    expect(api.sessionDownload.mock.calls.map((c) => c[2])).toEqual(["/l/README.md"]);
  });
});

describe("names that are not valid UTF-8 on their host (#7728)", () => {
  // A listing decodes such a name lossily: its bytes become U+FFFD, so the
  // name and its path no longer address the file.
  const LOSSY = "caf\uFFFD.txt";

  beforeEach(() => {
    platform.windows = false;
    platform.mac = false;
  });

  it("skips and reports a remote one instead of writing a mangled name", async () => {
    api.sessionListFiles.mockImplementation(async (_s: string, path: string) =>
      path === "/r/proj" ? [named(path, LOSSY), named(path, "ok.txt")] : []
    );
    await copyPaneEntry("remote", dir("/r/proj"), "/l", queued);
    expect(api.sessionDownload.mock.calls.map((c) => c[2])).toEqual(["/l/proj/ok.txt"]);
    expect(ui.toast.failure.mock.calls[0][0].details).toEqual([
      `/r/proj/${LOSSY}: the name is not valid text (UTF-8) on its system`,
    ]);
  });

  it("skips and reports a local one on an upload", async () => {
    api.localListDir.mockImplementation(async (path: string) =>
      path === "/l/up" ? [named(path, LOSSY), named(path, "ok.txt")] : []
    );
    await copyPaneEntry("local", dir("/l/up"), "/r", queued);
    expect(api.sessionUpload.mock.calls.map((c) => c[2])).toEqual(["/r/up/ok.txt"]);
    expect(ui.toast.failure).toHaveBeenCalledTimes(1);
  });

  it("refuses one the user picked", async () => {
    const ok = await copyBetweenPanes({
      from: "remote",
      entries: [named("/r", LOSSY)],
      destDir: "/l",
      remote: byteBased,
    });
    expect(ok).toBe(false);
    expect(api.sessionDownloadToLocalFile).not.toHaveBeenCalled();
  });
});

describe("no-clobber unless Replace was confirmed (#7734)", () => {
  /** The `overwrite` argument of every call to an api mock. */
  const overwriteOf = (mock: { mock: { calls: unknown[][] } }) => mock.mock.calls.map((c) => c[3]);

  it("asks the queued legs not to replace an existing file by default", async () => {
    await uploadLocalFile(queued, "/l/a", "/r/a", false);
    await downloadToLocal(queued, "/r/b", "/l/b", false);
    expect(overwriteOf(api.sessionUpload)).toEqual([false]);
    expect(overwriteOf(api.sessionDownload)).toEqual([false]);
  });

  it("asks the byte-based legs not to replace an existing file by default", async () => {
    await uploadLocalFile(byteBased, "/l/a", "/r/a", false);
    await downloadToLocal(byteBased, "/r/b", "/l/b", false);
    expect(api.sessionUploadLocalFile).toHaveBeenCalledWith("s1", "/l/a", "/r/a", false);
    expect(api.sessionDownloadToLocalFile).toHaveBeenCalledWith("s1", "/r/b", "/l/b", false);
  });

  it("passes a confirmed Replace down to every leg", async () => {
    await uploadLocalFile(queued, "/l/a", "/r/a", true);
    await downloadToLocal(byteBased, "/r/b", "/l/b", true);
    expect(overwriteOf(api.sessionUpload)).toEqual([true]);
    expect(api.sessionDownloadToLocalFile).toHaveBeenCalledWith("s1", "/r/b", "/l/b", true);
  });

  it("copies between the panes without replacing unless the request says so", async () => {
    await copyBetweenPanes({
      from: "local",
      entries: [file("/l/a")],
      destDir: "/r",
      remote: queued,
    });
    await copyBetweenPanes({
      from: "remote",
      entries: [file("/r/b")],
      destDir: "/l",
      remote: queued,
      overwrite: true,
    });
    expect(overwriteOf(api.sessionUpload)).toEqual([false]);
    expect(overwriteOf(api.sessionDownload)).toEqual([true]);
  });

  it("hands the decision to every file of a folder copy", async () => {
    api.localListDir.mockImplementation(async (path: string) =>
      path === "/l/proj" ? [file("/l/proj/x"), dir("/l/proj/sub")] : [file("/l/proj/sub/y")]
    );
    await copyPaneEntry("local", dir("/l/proj"), "/r", queued, { overwrite: true });
    expect(overwriteOf(api.sessionUpload)).toEqual([true, true]);
    api.sessionUpload.mockClear();
    await copyPaneEntry("local", dir("/l/proj"), "/r", queued);
    expect(overwriteOf(api.sessionUpload)).toEqual([false, false]);
  });

  it("lets a continued folder paste rewrite the files it left partly copied", async () => {
    api.localListDir.mockResolvedValue([file("/l/proj/x")]);
    api.sessionListFiles.mockResolvedValue([]);
    await copyPaneFolder("local", "/l/proj", "/r/proj", queued, { continueExisting: true });
    expect(overwriteOf(api.sessionUpload)).toEqual([true]);
  });

  it("seeds a drag-out staging download that may replace its own staging file", async () => {
    await startQueuedDownload("s1", "/r/b", "/tmp/stage/b", true, undefined, false);
    expect(overwriteOf(api.sessionDownload)).toEqual([true]);
  });
});

/**
 * Names that are not valid UTF-8 cross between this computer and an agent
 * host by their bytes (#7853): the local path travels as a raw address
 * through the transfer queue, and the destination is joined on the bytes.
 */
describe("names that are not valid UTF-8 between this computer and an agent (#7853)", () => {
  /** `/l/up/caf\xE9.bin` and `/r/up/caf\xE9.bin` as raw addresses. */
  const LOCAL_RAW = "\u0000raw:L2wvdXAvY2Fm6S5iaW4";
  const REMOTE_RAW = "\u0000raw:L3IvdXAvY2Fm6S5iaW4";
  const rawEntry = (path: string): FileEntry =>
    ({
      name: "caf�.bin",
      path,
      rawPath: path.slice("\u0000raw:".length),
      undecodableName: true,
      isDirectory: false,
      size: 1,
      modified: "",
    }) as FileEntry;

  beforeEach(() => {
    platform.windows = false;
    platform.mac = false;
  });

  it("uploads such a name by its bytes, through the queue, onto an agent host", async () => {
    api.localListDir.mockResolvedValue([rawEntry(LOCAL_RAW), named("/l/up", "ok.txt")]);
    await copyPaneEntry("local", dir("/l/up"), "/r", { ...queued, rawNames: true });
    expect(api.sessionUpload.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      [LOCAL_RAW, REMOTE_RAW],
      ["/l/up/ok.txt", "/r/up/ok.txt"],
    ]);
    expect(api.sessionUploadLocalFile).not.toHaveBeenCalled();
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });

  it("skips and reports such a name onto a session that does not keep bytes", async () => {
    api.localListDir.mockResolvedValue([rawEntry(LOCAL_RAW), named("/l/up", "ok.txt")]);
    await copyPaneEntry("local", dir("/l/up"), "/r", queued);
    expect(api.sessionUpload.mock.calls.map((c) => c[2])).toEqual(["/r/up/ok.txt"]);
    expect(ui.toast.failure.mock.calls[0][0].details).toEqual([
      "/l/up/caf�.bin: the name is not valid text (UTF-8) on its system",
    ]);
  });

  it("downloads such a name by its bytes, through the queue, onto Linux", async () => {
    api.sessionListFiles.mockImplementation(async (_s: string, path: string) =>
      path === "/r/up" ? [rawEntry(REMOTE_RAW)] : []
    );
    await copyPaneEntry("remote", dir("/r/up"), "/l", queued);
    expect(api.sessionDownload.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      [REMOTE_RAW, LOCAL_RAW],
    ]);
    expect(api.sessionDownloadToLocalFile).not.toHaveBeenCalled();
  });

  it("skips such a name on a download onto a Mac, whose disk refuses it", async () => {
    platform.mac = true;
    api.sessionListFiles.mockImplementation(async (_s: string, path: string) =>
      path === "/r/up" ? [rawEntry(REMOTE_RAW)] : []
    );
    await copyPaneEntry("remote", dir("/r/up"), "/l", queued);
    expect(api.sessionDownload).not.toHaveBeenCalled();
    expect(ui.toast.failure).toHaveBeenCalledTimes(1);
  });
});

describe("folder copy groups (#9133)", () => {
  it("files every transfer of one folder copy under one group", async () => {
    api.localListDir.mockImplementation(async (path: string) =>
      path === "/l/site"
        ? [file("/l/site/a.html"), dir("/l/site/css")]
        : [file("/l/site/css/b.css")]
    );
    await copyPaneEntry("local", dir("/l/site"), "/srv", queued);
    const groups = feedback.seedTransferQueueRow.mock.calls.map(([seed]) => seed.group);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ name: "site", destination: "/srv/site" });
    expect(groups[1].id).toBe(groups[0].id);
  });

  it("plans the walk beside the copy, so its files carry the planned totals (#9215)", async () => {
    api.localListDir.mockImplementation(async (path: string) =>
      path === "/l/site"
        ? [file("/l/site/a.html"), dir("/l/site/css"), file("/l/site/b.html")]
        : [file("/l/site/css/c.css")]
    );
    await copyPaneEntry("local", dir("/l/site"), "/srv", queued);
    const groups = feedback.seedTransferQueueRow.mock.calls.map(([seed]) => seed.group);
    expect(groups).toHaveLength(3);
    expect(groups[groups.length - 1]).toMatchObject({ totalFiles: 3, totalBytes: 3 });
  });

  it("never holds the copy back while the plan is still walking (#9215)", async () => {
    // A slow subfolder keeps the plan from finishing; the copy's first file
    // starts anyway, counted as before, and the later ones carry the plan.
    let release: (entries: FileEntry[]) => void = () => undefined;
    api.localListDir.mockImplementation((path: string) =>
      path === "/l/site"
        ? Promise.resolve([file("/l/site/a.html"), dir("/l/site/slow")])
        : new Promise<FileEntry[]>((resolve) => {
            release = resolve;
          })
    );
    const copy = copyPaneEntry("local", dir("/l/site"), "/srv", queued);
    await vi.waitFor(() => expect(feedback.seedTransferQueueRow).toHaveBeenCalledTimes(1));
    expect(feedback.seedTransferQueueRow.mock.calls[0][0].group.totalFiles).toBeUndefined();
    release([file("/l/site/slow/b.css")]);
    await copy;
    const groups = feedback.seedTransferQueueRow.mock.calls.map(([seed]) => seed.group);
    expect(groups).toHaveLength(2);
    expect(groups[1]).toMatchObject({ id: groups[0].id, totalFiles: 2, totalBytes: 2 });
  });

  it("counts the files it starts when continuing an interrupted copy (#9215)", async () => {
    api.sessionListFiles.mockImplementation(async (_s: string, path: string) =>
      path === "/r/site" ? [file("/r/site/a"), file("/r/site/b")] : []
    );
    api.localListDir.mockResolvedValue([]);
    await copyPaneFolder("remote", "/r/site", "/l/site", queued, { continueExisting: true });
    const groups = feedback.seedTransferQueueRow.mock.calls.map(([seed]) => seed.group);
    expect(groups.length).toBeGreaterThan(0);
    expect(groups.every((g) => g.totalFiles === undefined)).toBe(true);
  });

  it("gives two folder copies two groups", async () => {
    api.sessionListFiles.mockImplementation(async (path: string) => [file(`${path}/x`)]);
    await copyPaneEntry("remote", dir("/r/one"), "/l", queued);
    await copyPaneEntry("remote", dir("/r/two"), "/l", queued);
    const [first, second] = feedback.seedTransferQueueRow.mock.calls.map(([seed]) => seed.group);
    expect(first.name).toBe("one");
    expect(second.name).toBe("two");
    expect(first.id).not.toBe(second.id);
  });

  it("leaves a single file copy outside any group", async () => {
    await copyPaneEntry("local", file("/l/a.txt"), "/srv", queued);
    expect(feedback.seedTransferQueueRow.mock.calls[0][0].group).toBeUndefined();
  });
});

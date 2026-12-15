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
}));
vi.mock("@/services/api", () => api);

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

const platform = vi.hoisted(() => ({ windows: false }));
vi.mock("@/utils/platform", () => ({ isWindows: () => platform.windows }));

const ui = vi.hoisted(() => ({ toast: { failure: vi.fn() } }));
vi.mock("@/components/ui", () => ui);

import {
  copyBetweenPanes,
  copyPaneEntry,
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
  api.sessionUpload.mockImplementation(async (_s, _l, _r, onRegistered) => {
    onRegistered?.("t-up");
    return 1;
  });
  api.sessionDownload.mockImplementation(async (_s, _r, _l, onRegistered) => {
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
    expect(api.sessionUploadLocalFile).toHaveBeenCalledWith("s1", "/l/a", "/r/a");
    await copyBetweenPanes({
      from: "remote",
      entries: [file("/r/b")],
      destDir: "/l",
      remote: byteBased,
    });
    expect(api.sessionDownloadToLocalFile).toHaveBeenCalledWith("s1", "/r/b", "/l/b");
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

  it("stops at the first failed entry and reports failure", async () => {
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
    const tracked = await uploadLocalFile(queued, "/l/a", "/r/a", onRegistered);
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
    const tracked = await uploadLocalFile(byteBased, "/l/a", "/r/a");
    expect(tracked).toBe(false);
    expect(api.sessionUploadLocalFile).toHaveBeenCalledWith("s1", "/l/a", "/r/a");
  });

  it("downloadToLocal seeds a download row on a queue-capable session", async () => {
    const tracked = await downloadToLocal(queued, "/r/b", "/l/b");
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
    await expect(startQueuedDownload("s1", "/r/x", "/stage/x", onRegistered)).resolves.toBe(1);
    expect(api.sessionDownload).toHaveBeenCalledWith(
      "s1",
      "/r/x",
      "/stage/x",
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
    await startQueuedDownload("s1", "/r/x", "/stage/x", undefined, false);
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
    expect(await probePaneRemote("s9")).toEqual({ sessionId: "s9", queueCapable: true });
    api.sessionSupportsTransferQueue.mockRejectedValueOnce(new Error("gone"));
    const entries: LogEntry[] = [];
    const unsubscribe = onFrontendLog((e) => entries.push(e));
    expect(await probePaneRemote("s9")).toEqual({ sessionId: "s9", queueCapable: false });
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

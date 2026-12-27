import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/services/api", () => ({
  folderPasteBegin: vi.fn(() => Promise.resolve("paste-2")),
  folderPasteEnd: vi.fn(() => Promise.resolve()),
  folderPasteLinkTransfer: vi.fn(() => Promise.resolve()),
  localListDir: vi.fn(() => Promise.resolve([])),
  localMkdir: vi.fn(() => Promise.resolve()),
  sessionCheckPaste: vi.fn(() => Promise.resolve()),
  sessionCopy: vi.fn(() => Promise.resolve()),
  sessionCopyRemote: vi.fn(() => Promise.resolve(0)),
  sessionDeleteFile: vi.fn(() => Promise.resolve()),
  sessionDownload: vi.fn(() => Promise.resolve(0)),
  sessionHasExecCapability: vi.fn(() => Promise.reject(new Error("not sftp-backed"))),
  sessionKeepsRawNames: vi.fn(() => Promise.resolve(false)),
  sessionListFiles: vi.fn(() => Promise.resolve([])),
  sessionMkdir: vi.fn(() => Promise.resolve()),
  sessionReadFile: vi.fn(() => Promise.resolve(new Uint8Array([1]))),
  sessionRenameFile: vi.fn(() => Promise.resolve()),
  sessionSupportsRemoteCopy: vi.fn(() => Promise.resolve(false)),
  sessionSupportsTransferQueue: vi.fn(() => Promise.resolve(false)),
  sessionUpload: vi.fn(() => Promise.resolve(0)),
  sessionUploadLocalFile: vi.fn(() => Promise.resolve()),
  sessionWriteFile: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/store/layoutSelectors", () => ({
  getAllTabsAcrossGroupTrees: vi.fn(() => []),
}));

vi.mock("./transferFeedback", () => ({
  seedTransferQueueRow: vi.fn(),
}));

const ui = vi.hoisted(() => ({
  toast: { failure: vi.fn(), progress: vi.fn((spec: ToastProgress) => spec.id), dismiss: vi.fn() },
}));
vi.mock("@/components/ui", () => ui);
vi.mock("@/utils/platform", () => ({ isWindows: () => false, isMac: () => false }));

import type { ToastProgress } from "@/components/ui/Toast/toast";
import {
  folderPasteBegin,
  folderPasteEnd,
  folderPasteLinkTransfer,
  localListDir,
  localMkdir,
  sessionCheckPaste,
  sessionCopyRemote,
  sessionDeleteFile,
  sessionDownload,
  sessionKeepsRawNames,
  sessionSupportsTransferQueue,
  sessionListFiles,
  sessionMkdir,
  sessionReadFile,
  sessionRenameFile,
  sessionSupportsRemoteCopy,
  sessionUpload,
  sessionWriteFile,
  type InterruptedFolderPaste,
} from "@/services/api";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import type { FileEntry } from "@/types/connection";
import type { LogEntry, TerminalTab } from "@/types/terminal";
import { onFrontendLog } from "@/utils/frontendLog";
import {
  FolderPasteEndpointUnavailable,
  pasteFileLeg,
  pasteFolderRecorded,
  pasteFolderTree,
  pasteRemoteFolderToLocal,
  probeRemoteCopy,
  resolveLiveSession,
  retryInterruptedFolderPaste,
  type PasteTransport,
} from "./sessionFolderPaste";

function entry(name: string, path: string, size: number, isDirectory = false): FileEntry {
  return { name, path, isDirectory, size, modified: "", permissions: null, writable: null };
}

function tab(sessionId: string | null, connectionId?: string): TerminalTab {
  return { sessionId, connectionId, title: `tab-${connectionId}` } as TerminalTab;
}

const byteTransport: PasteTransport = {
  operation: "copy",
  sourceMode: "session",
  srcSession: "agent-src",
  destSession: "agent-dst",
  srcRemoteCopy: false,
  destRemoteCopy: false,
  destSftp: false,
  destQueueCapable: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAllTabsAcrossGroupTrees).mockReturnValue([]);
  vi.mocked(sessionListFiles).mockResolvedValue([]);
});

describe("pasteFileLeg — session-to-session copies (#3586)", () => {
  const streamable: PasteTransport = {
    operation: "copy",
    sourceMode: "session",
    srcSession: "docker-src",
    destSession: "sftp-dst",
    srcRemoteCopy: true,
    destRemoteCopy: true,
    destSftp: true,
    destQueueCapable: true,
  };

  it("streams a Docker-to-SFTP copy as one tracked transfer", async () => {
    await expect(pasteFileLeg(streamable, "/src/a.bin", "/dst/a.bin", false)).resolves.toBe(true);

    expect(vi.mocked(sessionCopyRemote)).toHaveBeenCalledWith(
      "docker-src",
      "/src/a.bin",
      "sftp-dst",
      "/dst/a.bin",
      false,
      expect.any(Function)
    );
    expect(vi.mocked(sessionReadFile)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionWriteFile)).not.toHaveBeenCalled();
  });

  it("streams a Docker-to-Docker copy (neither end is SFTP)", async () => {
    await pasteFileLeg(
      { ...streamable, destSession: "docker-dst", destSftp: false },
      "/src/a.bin",
      "/dst/a.bin",
      false
    );

    expect(vi.mocked(sessionCopyRemote)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sessionReadFile)).not.toHaveBeenCalled();
  });

  it("keeps the byte-based fallback when an end cannot stream (FTP, agent)", async () => {
    await expect(
      pasteFileLeg(
        { ...streamable, destSession: "ftp-dst", destRemoteCopy: false, destSftp: false },
        "/src/a.bin",
        "/dst/a.bin",
        false
      )
    ).resolves.toBe(false);

    expect(vi.mocked(sessionCopyRemote)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionReadFile)).toHaveBeenCalledWith("docker-src", "/src/a.bin");
    expect(vi.mocked(sessionWriteFile)).toHaveBeenCalledWith(
      "ftp-dst",
      "/dst/a.bin",
      expect.any(Uint8Array),
      false
    );
  });

  // Only a confirmed Replace writes over a file (#7743).
  it("passes a confirmed Replace to a streamed copy", async () => {
    await pasteFileLeg({ ...streamable, overwrite: true }, "/src/a.bin", "/dst/a.bin", false);

    expect(vi.mocked(sessionCopyRemote).mock.calls[0][4]).toBe(true);
  });

  it("passes a confirmed Replace to the byte-based fallback", async () => {
    await pasteFileLeg(
      { ...streamable, destRemoteCopy: false, overwrite: true },
      "/src/a.bin",
      "/dst/a.bin",
      false
    );

    expect(vi.mocked(sessionWriteFile).mock.calls[0][3]).toBe(true);
  });

  it("refuses an existing file without a confirmed Replace", async () => {
    vi.mocked(sessionCopyRemote).mockRejectedValueOnce(
      new Error("/dst/a.bin: already exists; it was not replaced")
    );

    await expect(pasteFileLeg(streamable, "/src/a.bin", "/dst/a.bin", false)).rejects.toThrow(
      /already exists/
    );
    expect(vi.mocked(sessionCopyRemote).mock.calls[0][4]).toBe(false);
  });
});

describe("pasteFolderTree — continuing an interrupted paste (#3630)", () => {
  it("copies only the files the destination lacks or holds partly", async () => {
    vi.mocked(sessionListFiles).mockImplementation(async (id, path) => {
      if (id === "agent-src" && path === "/src/f") {
        return [
          entry("done.txt", "/src/f/done.txt", 10),
          entry("partial.txt", "/src/f/partial.txt", 10),
          entry("missing.txt", "/src/f/missing.txt", 10),
        ];
      }
      if (id === "agent-dst" && path === "/dst/f") {
        return [
          entry("done.txt", "/dst/f/done.txt", 10),
          entry("partial.txt", "/dst/f/partial.txt", 4),
        ];
      }
      return [];
    });

    await pasteFolderTree({ ...byteTransport, continueExisting: true }, "/src/f", "/dst/f");

    // The existing destination folder is reused, not re-created.
    expect(vi.mocked(sessionMkdir)).not.toHaveBeenCalled();
    const read = vi.mocked(sessionReadFile).mock.calls.map((c) => c[1]);
    expect(read).toEqual(["/src/f/partial.txt", "/src/f/missing.txt"]);
    expect(vi.mocked(sessionWriteFile)).toHaveBeenCalledTimes(2);
  });

  it("creates a destination folder that does not exist yet", async () => {
    vi.mocked(sessionListFiles).mockImplementation(async (id, path) => {
      if (id === "agent-dst") throw new Error(`no such dir ${path}`);
      return path === "/src/f" ? [entry("a.txt", "/src/f/a.txt", 3)] : [];
    });

    await pasteFolderTree({ ...byteTransport, continueExisting: true }, "/src/f", "/dst/f");

    expect(vi.mocked(sessionMkdir)).toHaveBeenCalledWith("agent-dst", "/dst/f");
    expect(vi.mocked(sessionReadFile)).toHaveBeenCalledWith("agent-src", "/src/f/a.txt");
  });

  it("never takes the same-session rename shortcut when continuing a move", async () => {
    vi.mocked(sessionListFiles).mockImplementation(async (_id, path) =>
      path === "/src/f" ? [entry("a.txt", "/src/f/a.txt", 3)] : []
    );
    const sameSessionMove: PasteTransport = {
      ...byteTransport,
      operation: "cut",
      srcSession: "agent-dst",
      continueExisting: true,
    };

    await pasteFolderTree(sameSessionMove, "/src/f", "/dst/f");

    // The file is moved on its own; the folder itself is never renamed onto
    // the partly copied destination.
    expect(vi.mocked(sessionRenameFile)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sessionRenameFile)).toHaveBeenCalledWith(
      "agent-dst",
      "/src/f/a.txt",
      "/dst/f/a.txt"
    );
  });
});

describe("pasteFolderRecorded — linking files to the manifest (#3643)", () => {
  const uploadTransport: PasteTransport = {
    operation: "copy",
    sourceMode: "local",
    srcSession: null,
    destSession: "sftp-dst",
    srcRemoteCopy: false,
    destRemoteCopy: true,
    destSftp: true,
    destQueueCapable: true,
  };

  it("links every tracked upload to the recorded paste", async () => {
    vi.mocked(localListDir).mockResolvedValue([
      entry("a.txt", "/src/f/a.txt", 5),
      entry("b.txt", "/src/f/b.txt", 5),
    ]);
    let n = 0;
    vi.mocked(sessionUpload).mockImplementation(async (_s, _l, _r, _o, onRegistered) => {
      onRegistered?.(`t-${++n}`);
      return 5;
    });

    await pasteFolderRecorded(uploadTransport, "/src/f", "/dst/f");

    expect(vi.mocked(folderPasteLinkTransfer).mock.calls).toEqual([
      ["paste-2", "t-1"],
      ["paste-2", "t-2"],
    ]);
    expect(vi.mocked(folderPasteEnd)).toHaveBeenCalledWith("paste-2");
  });

  it("links a session-to-session streamed copy too", async () => {
    vi.mocked(sessionListFiles).mockImplementation(async (id) =>
      id === "sftp-src" ? [entry("a.txt", "/src/f/a.txt", 5)] : []
    );
    vi.mocked(sessionCopyRemote).mockImplementation(async (_s, _p, _d, _dp, _o, onRegistered) => {
      onRegistered?.("remote-1");
      return 5;
    });

    await pasteFolderRecorded(
      { ...uploadTransport, sourceMode: "session", srcSession: "sftp-src", srcRemoteCopy: true },
      "/src/f",
      "/dst/f"
    );

    expect(vi.mocked(folderPasteLinkTransfer)).toHaveBeenCalledWith("paste-2", "remote-1");
  });

  it("links nothing when the paste could not be recorded", async () => {
    vi.mocked(folderPasteBegin).mockRejectedValueOnce(new Error("no persistence"));
    vi.mocked(localListDir).mockResolvedValue([entry("a.txt", "/src/f/a.txt", 5)]);
    vi.mocked(sessionUpload).mockImplementation(async (_s, _l, _r, _o, onRegistered) => {
      onRegistered?.("t-1");
      return 5;
    });

    await pasteFolderRecorded(uploadTransport, "/src/f", "/dst/f");

    expect(vi.mocked(sessionUpload)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(folderPasteLinkTransfer)).not.toHaveBeenCalled();
  });

  it("never fails the paste when linking fails", async () => {
    vi.mocked(folderPasteLinkTransfer).mockRejectedValueOnce(new Error("ipc down"));
    vi.mocked(localListDir).mockResolvedValue([entry("a.txt", "/src/f/a.txt", 5)]);
    vi.mocked(sessionUpload).mockImplementation(async (_s, _l, _r, _o, onRegistered) => {
      onRegistered?.("t-1");
      return 5;
    });

    await expect(pasteFolderRecorded(uploadTransport, "/src/f", "/dst/f")).resolves.toBe(true);
    expect(vi.mocked(folderPasteEnd)).toHaveBeenCalledWith("paste-2");
  });
});

describe("resolveLiveSession", () => {
  it("prefers the recorded session, else the open tab of the same connection", () => {
    vi.mocked(getAllTabsAcrossGroupTrees).mockReturnValue([
      tab(null, "conn-a"),
      tab("new-a", "conn-a"),
      tab("live-b", "conn-b"),
    ]);
    expect(resolveLiveSession({ sessionId: "live-b", path: "/" })).toBe("live-b");
    expect(resolveLiveSession({ sessionId: "gone", connectionId: "conn-a", path: "/" })).toBe(
      "new-a"
    );
    expect(resolveLiveSession({ sessionId: "gone", connectionId: "conn-x", path: "/" })).toBeNull();
    expect(resolveLiveSession({ sessionId: "gone", path: "/" })).toBeNull();
  });
});

describe("retryInterruptedFolderPaste (#3630)", () => {
  const interrupted: InterruptedFolderPaste = {
    id: "old",
    operation: "copy",
    source: { path: "/home/u/proj", label: "Local" },
    destination: { sessionId: "dead", connectionId: "conn-web", label: "web", path: "/srv/proj" },
    startedAtMs: 1,
  };

  it("refuses when the destination connection is not open", async () => {
    await expect(retryInterruptedFolderPaste(interrupted)).rejects.toBeInstanceOf(
      FolderPasteEndpointUnavailable
    );
    expect(vi.mocked(sessionMkdir)).not.toHaveBeenCalled();
    expect(vi.mocked(folderPasteBegin)).not.toHaveBeenCalled();
  });

  it("continues on the reconnected session, recorded as a fresh paste", async () => {
    vi.mocked(getAllTabsAcrossGroupTrees).mockReturnValue([tab("web-2", "conn-web")]);
    vi.mocked(localListDir).mockResolvedValue([
      entry("a.txt", "/home/u/proj/a.txt", 5),
      entry("b.txt", "/home/u/proj/b.txt", 5),
    ]);
    vi.mocked(sessionListFiles).mockResolvedValue([entry("a.txt", "/srv/proj/a.txt", 5)]);
    const { sessionSupportsTransferQueue } = await import("@/services/api");
    vi.mocked(sessionSupportsTransferQueue).mockResolvedValue(true);

    await retryInterruptedFolderPaste(interrupted);

    expect(vi.mocked(folderPasteBegin)).toHaveBeenCalledWith(
      "copy",
      expect.objectContaining({ sessionId: null, path: "/home/u/proj" }),
      expect.objectContaining({ sessionId: "web-2", path: "/srv/proj" })
    );
    // Only the missing file is uploaded, over the reconnected session.
    expect(vi.mocked(sessionUpload)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sessionUpload)).toHaveBeenCalledWith(
      "web-2",
      "/home/u/proj/b.txt",
      "/srv/proj/b.txt",
      true,
      expect.any(Function)
    );
    expect(vi.mocked(folderPasteEnd)).toHaveBeenCalledWith("paste-2");
  });

  it("streams a session-to-session retry when both ends can stream", async () => {
    vi.mocked(getAllTabsAcrossGroupTrees).mockReturnValue([
      tab("web-2", "conn-web"),
      tab("box-2", "conn-box"),
    ]);
    vi.mocked(sessionSupportsRemoteCopy).mockResolvedValue(true);
    vi.mocked(sessionListFiles).mockImplementation(async (id) =>
      id === "box-2" ? [entry("a.bin", "/data/a.bin", 5)] : []
    );

    await retryInterruptedFolderPaste({
      ...interrupted,
      source: { sessionId: "gone", connectionId: "conn-box", label: "box", path: "/data" },
    });

    expect(vi.mocked(sessionSupportsRemoteCopy)).toHaveBeenCalledWith("box-2");
    expect(vi.mocked(sessionSupportsRemoteCopy)).toHaveBeenCalledWith("web-2");
    expect(vi.mocked(sessionCopyRemote)).toHaveBeenCalledWith(
      "box-2",
      "/data/a.bin",
      "web-2",
      "/srv/proj/a.bin",
      true,
      expect.any(Function)
    );
    expect(vi.mocked(sessionReadFile)).not.toHaveBeenCalled();
  });

  it("re-copies the file that was in flight at the quit, linked to the new paste", async () => {
    // After a restart the file in flight has no paused row of its own (the
    // backend drops it, #3643): its partial destination is shorter than the
    // source, so the Retry copies it again as part of the folder.
    vi.mocked(getAllTabsAcrossGroupTrees).mockReturnValue([tab("web-2", "conn-web")]);
    vi.mocked(localListDir).mockResolvedValue([
      entry("done.bin", "/home/u/proj/done.bin", 50),
      entry("in-flight.bin", "/home/u/proj/in-flight.bin", 50),
      entry("todo.bin", "/home/u/proj/todo.bin", 50),
    ]);
    vi.mocked(sessionListFiles).mockResolvedValue([
      entry("done.bin", "/srv/proj/done.bin", 50),
      entry("in-flight.bin", "/srv/proj/in-flight.bin", 20),
    ]);
    const { sessionSupportsTransferQueue } = await import("@/services/api");
    vi.mocked(sessionSupportsTransferQueue).mockResolvedValue(true);
    vi.mocked(sessionUpload).mockImplementation(async (_s, local, _r, _o, onRegistered) => {
      onRegistered?.(`t:${local}`);
      return 50;
    });

    await retryInterruptedFolderPaste(interrupted);

    expect(vi.mocked(sessionUpload).mock.calls.map((c) => c[1])).toEqual([
      "/home/u/proj/in-flight.bin",
      "/home/u/proj/todo.bin",
    ]);
    expect(vi.mocked(folderPasteLinkTransfer).mock.calls).toEqual([
      ["paste-2", "t:/home/u/proj/in-flight.bin"],
      ["paste-2", "t:/home/u/proj/todo.bin"],
    ]);
    expect(vi.mocked(folderPasteEnd)).toHaveBeenCalledWith("paste-2");
  });
});

describe("retryInterruptedFolderPaste — remote → local (#3912)", () => {
  const interrupted: InterruptedFolderPaste = {
    id: "old",
    operation: "copy",
    source: { sessionId: "dead", connectionId: "conn-web", label: "web", path: "/srv/logs" },
    destination: { sessionId: null, connectionId: null, label: "Local", path: "/home/u/logs" },
    startedAtMs: 1,
  };

  beforeEach(() => {
    vi.mocked(sessionSupportsTransferQueue).mockResolvedValue(true);
    vi.mocked(sessionListFiles).mockImplementation(async (_s, path) =>
      path === "/srv/logs"
        ? [entry("a.log", "/srv/logs/a.log", 5), entry("b.log", "/srv/logs/b.log", 5)]
        : []
    );
    vi.mocked(localListDir).mockImplementation(async (path) =>
      path === "/home/u/logs" ? [entry("a.log", "/home/u/logs/a.log", 5)] : []
    );
  });

  it("refuses when the source connection is not open", async () => {
    await expect(retryInterruptedFolderPaste(interrupted)).rejects.toThrow(
      "Connect to web first, then retry."
    );
    expect(vi.mocked(folderPasteBegin)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionDownload)).not.toHaveBeenCalled();
  });

  it("downloads only the missing files over the reconnected session, recorded afresh", async () => {
    vi.mocked(getAllTabsAcrossGroupTrees).mockReturnValue([tab("web-2", "conn-web")]);
    vi.mocked(sessionDownload).mockImplementationOnce(async (_s, _r, _l, _o, onRegistered) => {
      onRegistered?.("xfer-b");
      return 5;
    });

    await retryInterruptedFolderPaste(interrupted);

    expect(vi.mocked(folderPasteBegin)).toHaveBeenCalledWith(
      "copy",
      expect.objectContaining({ sessionId: "web-2", connectionId: "conn-web", path: "/srv/logs" }),
      expect.objectContaining({ sessionId: null, path: "/home/u/logs" })
    );
    expect(vi.mocked(sessionDownload)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sessionDownload)).toHaveBeenCalledWith(
      "web-2",
      "/srv/logs/b.log",
      "/home/u/logs/b.log",
      true,
      expect.any(Function)
    );
    // The local folder is already there: it is merged into, not recreated.
    expect(vi.mocked(localMkdir)).not.toHaveBeenCalled();
    expect(vi.mocked(folderPasteLinkTransfer)).toHaveBeenCalledWith("paste-2", "xfer-b");
    expect(vi.mocked(folderPasteEnd)).toHaveBeenCalledWith("paste-2");
  });

  it("creates the local folder when it is missing and copies everything", async () => {
    vi.mocked(getAllTabsAcrossGroupTrees).mockReturnValue([tab("web-2", "conn-web")]);
    vi.mocked(localListDir).mockRejectedValue(new Error("No such file or directory"));

    await retryInterruptedFolderPaste(interrupted);

    expect(vi.mocked(localMkdir)).toHaveBeenCalledWith("/home/u/logs");
    expect(vi.mocked(sessionDownload).mock.calls.map((c) => c[1])).toEqual([
      "/srv/logs/a.log",
      "/srv/logs/b.log",
    ]);
  });

  it("finishes a move by removing the remote source once the rest landed", async () => {
    vi.mocked(getAllTabsAcrossGroupTrees).mockReturnValue([tab("web-2", "conn-web")]);

    await retryInterruptedFolderPaste({ ...interrupted, operation: "cut" });

    expect(vi.mocked(sessionDeleteFile)).toHaveBeenCalledWith("web-2", "/srv/logs");
    const download = vi.mocked(sessionDownload).mock.invocationCallOrder[0];
    const del = vi.mocked(sessionDeleteFile).mock.invocationCallOrder[0];
    expect(download).toBeLessThan(del);
  });
});

describe("pasteFileLeg — a file pasted onto itself across sessions (#5355)", () => {
  it("is refused before it is read, written or deleted", async () => {
    vi.mocked(sessionCheckPaste).mockRejectedValueOnce(
      new Error("copy /d/f to /d/f refused: source and destination are the same file")
    );
    const cut: PasteTransport = { ...byteTransport, operation: "cut" };

    await expect(pasteFileLeg(cut, "/d/f", "/d/f", true)).rejects.toThrow("same file");

    expect(vi.mocked(sessionCheckPaste)).toHaveBeenCalledWith(
      "agent-dst",
      "/d/f",
      "/d/f",
      "agent-src"
    );
    expect(vi.mocked(sessionReadFile)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionWriteFile)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionDeleteFile)).not.toHaveBeenCalled();
  });

  it("is not asked again for each file of a folder", async () => {
    await pasteFileLeg(byteTransport, "/d/f", "/e/f", false);

    expect(vi.mocked(sessionCheckPaste)).not.toHaveBeenCalled();
  });
});

describe("probeRemoteCopy (#4520)", () => {
  it("a failed probe means no remote copy, and leaves a DEBUG trace", async () => {
    vi.mocked(sessionSupportsRemoteCopy).mockRejectedValueOnce(new Error("session gone"));
    const entries: LogEntry[] = [];
    const unsubscribe = onFrontendLog((e) => entries.push(e));
    await expect(probeRemoteCopy("s1")).resolves.toBe(false);
    unsubscribe();
    const trace = entries.find((e) => e.message.includes("remote-copy support of session s1"));
    expect(trace?.level).toBe("DEBUG");
    expect(trace?.message).toContain("session gone");
  });
});

describe("pasteFolderTree — a same-session paste into itself (#5330)", () => {
  const sameSession: PasteTransport = { ...byteTransport, srcSession: "agent-dst" };

  it("asks the backend before creating anything and stops when it refuses", async () => {
    vi.mocked(sessionCheckPaste).mockRejectedValueOnce(
      new Error("copy /src/f to /src/f/copy refused: the destination is inside the source folder")
    );
    vi.mocked(sessionListFiles).mockResolvedValue([entry("a.txt", "/src/f/a.txt", 3)]);

    await expect(pasteFolderTree(sameSession, "/src/f", "/link/copy")).rejects.toThrow(
      "the destination is inside the source folder"
    );

    expect(vi.mocked(sessionCheckPaste)).toHaveBeenCalledWith("agent-dst", "/src/f", "/link/copy");
    expect(vi.mocked(sessionMkdir)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionWriteFile)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionDeleteFile)).not.toHaveBeenCalled();
  });

  it("checks a same-session move copied file by file, so it never deletes its own copy", async () => {
    vi.mocked(sessionCheckPaste).mockRejectedValueOnce(new Error("refused"));
    const move: PasteTransport = { ...sameSession, operation: "cut", continueExisting: true };

    await expect(pasteFolderTree(move, "/src/f", "/src/f/sub")).rejects.toThrow("refused");

    expect(vi.mocked(sessionRenameFile)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionDeleteFile)).not.toHaveBeenCalled();
  });

  it("asks with the source session when the two ends are different sessions (#5355)", async () => {
    await pasteFolderTree(byteTransport, "/src/f", "/dst/f");

    expect(vi.mocked(sessionCheckPaste)).toHaveBeenCalledWith(
      "agent-dst",
      "/src/f",
      "/dst/f",
      "agent-src"
    );
  });

  it("stops a cross-session folder paste the backend refuses before creating anything (#5355)", async () => {
    vi.mocked(sessionCheckPaste).mockRejectedValueOnce(
      new Error("copy /d to /d/sub/copy refused: the destination is inside the source folder")
    );
    vi.mocked(sessionListFiles).mockResolvedValue([entry("a.txt", "/d/a.txt", 3)]);
    const cut: PasteTransport = { ...byteTransport, operation: "cut" };

    await expect(pasteFolderTree(cut, "/d", "/d/sub/copy")).rejects.toThrow(
      "the destination is inside the source folder"
    );

    expect(vi.mocked(sessionMkdir)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionWriteFile)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionDeleteFile)).not.toHaveBeenCalled();
  });

  it("copies the source as it was, even when the backend cannot see the alias", async () => {
    // An FTP-like backend: `/link` is a symlink to `/src`, which it cannot
    // resolve, so the check passes. Every created folder shows up in the
    // source listing, as it would on the server.
    const dirs = new Map<string, FileEntry[]>([["/src", [entry("a.txt", "/src/a.txt", 3)]]]);
    vi.mocked(sessionListFiles).mockImplementation(async (_id, path) => [
      ...(dirs.get(path) ?? []),
    ]);
    vi.mocked(sessionMkdir).mockImplementation(async (_id, path) => {
      if (path.split("/").length > 6) throw new Error(`recursed into its own copy: ${path}`);
      const real = path.replace(/^\/link/, "/src");
      const parent = real.slice(0, real.lastIndexOf("/"));
      const name = real.slice(real.lastIndexOf("/") + 1);
      dirs.set(parent, [...(dirs.get(parent) ?? []), entry(name, real, 0, true)]);
      dirs.set(real, []);
    });

    await pasteFolderTree(sameSession, "/src", "/link/copy");

    expect(vi.mocked(sessionMkdir).mock.calls).toEqual([["agent-dst", "/link/copy"]]);
    expect(vi.mocked(sessionWriteFile).mock.calls.map((c) => c[1])).toEqual(["/link/copy/a.txt"]);
  });
});

describe("remote names that are not one safe path component (#7293)", () => {
  /** A listing of `/src/proj` with hostile names beside one real file. */
  function hostileListing() {
    vi.mocked(sessionListFiles).mockImplementation(async (_s, path) =>
      path === "/src/proj"
        ? [
            entry("../../.ssh/authorized_keys", "/src/proj/../../.ssh/authorized_keys", 1),
            entry("..\\..\\x.bat", "/src/proj/..\\..\\x.bat", 1),
            entry("..", "/src/proj/..", 0, true),
            entry("nul\u0000byte", "/src/proj/nul\u0000byte", 1),
            entry("ok.txt", "/src/proj/ok.txt", 1),
          ]
        : []
    );
  }

  it("a session → session folder paste skips and reports them, writing only safe names", async () => {
    hostileListing();
    await pasteFolderTree(byteTransport, "/src/proj", "/dst/proj");

    expect(vi.mocked(sessionMkdir).mock.calls.map((c) => c[1])).toEqual(["/dst/proj"]);
    expect(vi.mocked(sessionWriteFile).mock.calls.map((c) => c[1])).toEqual(["/dst/proj/ok.txt"]);
    expect(ui.toast.failure).toHaveBeenCalledTimes(1);
    expect(ui.toast.failure.mock.calls[0][0].title).toBe("Couldn't copy 4 items");
  });

  it("a session → session move keeps its source when an entry was skipped", async () => {
    hostileListing();
    await pasteFolderTree({ ...byteTransport, operation: "cut" }, "/src/proj", "/dst/proj");

    expect(vi.mocked(sessionDeleteFile)).not.toHaveBeenCalled();
    expect(ui.toast.failure.mock.calls[0][0].next).toBe("The source folder was kept.");
  });

  it("a session → local folder paste skips them and a move keeps its source", async () => {
    hostileListing();
    vi.mocked(sessionSupportsTransferQueue).mockResolvedValue(true);
    await pasteRemoteFolderToLocal(
      "cut",
      { sessionId: "web", queueCapable: true },
      "/src/proj",
      "/home/u/proj"
    );

    expect(vi.mocked(localMkdir).mock.calls.map((c) => c[0])).toEqual(["/home/u/proj"]);
    expect(vi.mocked(sessionDownload).mock.calls.map((c) => c[2])).toEqual(["/home/u/proj/ok.txt"]);
    expect(vi.mocked(sessionDeleteFile)).not.toHaveBeenCalled();
    expect(ui.toast.failure).toHaveBeenCalledTimes(1);
    expect(ui.toast.failure.mock.calls[0][0].details).toHaveLength(4);
  });

  it("a clean session → local move still removes its source", async () => {
    vi.mocked(sessionListFiles).mockImplementation(async (_s, path) =>
      path === "/src/proj" ? [entry("ok.txt", "/src/proj/ok.txt", 1)] : []
    );
    await pasteRemoteFolderToLocal(
      "cut",
      { sessionId: "web", queueCapable: true },
      "/src/proj",
      "/home/u/proj"
    );
    expect(vi.mocked(sessionDeleteFile)).toHaveBeenCalledWith("web", "/src/proj");
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });
});

describe("symbolic links to folders in a folder paste (#7723)", () => {
  function folderLink(name: string, path: string, target: string): FileEntry {
    return { ...entry(name, path, 0, true), isSymlink: true, symlinkTarget: target };
  }

  it("a local → session paste does not descend into a linked folder", async () => {
    vi.mocked(localListDir).mockImplementation(async (path) =>
      path === "/home/u/proj"
        ? [
            folderLink("home", "/home/u/proj/home", "/home/u"),
            entry("a.txt", "/home/u/proj/a.txt", 1),
          ]
        : [entry("id_ed25519", `${path}/id_ed25519`, 1)]
    );
    await pasteFolderTree(
      {
        operation: "copy",
        sourceMode: "local",
        srcSession: null,
        destSession: "agent-dst",
        srcRemoteCopy: false,
        destRemoteCopy: false,
        destSftp: false,
        destQueueCapable: false,
      },
      "/home/u/proj",
      "/dst/proj"
    );

    expect(vi.mocked(localListDir).mock.calls.map((c) => c[0])).toEqual(["/home/u/proj"]);
    expect(vi.mocked(sessionMkdir).mock.calls.map((c) => c[1])).toEqual(["/dst/proj"]);
    expect(ui.toast.failure).toHaveBeenCalledTimes(1);
    expect(ui.toast.failure.mock.calls[0][0].details).toEqual(["/home/u/proj/home → /home/u"]);
  });

  it("a session → local move keeps its source when a linked folder was skipped", async () => {
    vi.mocked(sessionListFiles).mockImplementation(async (_s, path) =>
      path === "/src/proj"
        ? [folderLink("root", "/src/proj/root", "/"), entry("ok.txt", "/src/proj/ok.txt", 1)]
        : []
    );
    await pasteRemoteFolderToLocal(
      "cut",
      { sessionId: "web", queueCapable: true },
      "/src/proj",
      "/home/u/proj"
    );

    // The copy and its plan (#9215) list the folder; neither lists the link.
    expect(new Set(vi.mocked(sessionListFiles).mock.calls.map((c) => c[1]))).toEqual(
      new Set(["/src/proj"])
    );
    expect(vi.mocked(sessionDownload).mock.calls.map((c) => c[2])).toEqual(["/home/u/proj/ok.txt"]);
    expect(vi.mocked(sessionDeleteFile)).not.toHaveBeenCalled();
    expect(ui.toast.failure).toHaveBeenCalledTimes(1);
    expect(ui.toast.failure.mock.calls[0][0].next).toBe("The source folder was kept.");
  });
});

describe("a folder paste past 100,000 entries (#7807)", () => {
  it("snapshots and copies a 120,000-entry folder listed in pages", async () => {
    const all = Array.from({ length: 120_000 }, (_, i) => entry(`f${i}`, `/src/huge/f${i}`, 1));
    vi.mocked(sessionListFiles).mockImplementation(async (_s, path, onPage) => {
      if (path !== "/src/huge") return [];
      // The paged listing reports each 50,000-entry page as it arrives.
      for (let at = 0; at < all.length; at += 50_000) {
        onPage?.(Math.min(50_000, all.length - at));
      }
      return all;
    });

    await pasteFolderTree(byteTransport, "/src/huge", "/dst/huge");

    expect(vi.mocked(sessionMkdir).mock.calls.map((c) => c[1])).toEqual(["/dst/huge"]);
    expect(vi.mocked(sessionWriteFile)).toHaveBeenCalledTimes(120_000);
    expect(ui.toast.progress).toHaveBeenCalled();
    expect(ui.toast.dismiss).toHaveBeenCalledTimes(1);
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });

  it("stops before copying anything when the source lists past the bound", async () => {
    vi.mocked(sessionListFiles).mockImplementation(async (_s, _path, onPage) => {
      for (;;) onPage?.(50_000);
    });

    await expect(pasteFolderTree(byteTransport, "/src/endless", "/dst/endless")).rejects.toThrow(
      /more than 1,000,000 items/
    );
    expect(vi.mocked(sessionMkdir)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionWriteFile)).not.toHaveBeenCalled();
  });
});

/**
 * A local name that is not valid UTF-8 is uploaded by its bytes onto an
 * agent host, and skipped and reported onto any other session (#7853).
 */
describe("pasteFolderTree — local names that are not valid UTF-8 (#7853)", () => {
  /** `/src/f/caf\xE9.txt` and `/dst/f/caf\xE9.txt` as raw addresses. */
  const SRC_RAW = "\u0000raw:L3NyYy9mL2NhZukudHh0";
  const DST_RAW = "\u0000raw:L2RzdC9mL2NhZukudHh0";
  const rawEntry: FileEntry = {
    ...entry("caf\uFFFD.txt", SRC_RAW, 5),
    rawPath: SRC_RAW.slice("\u0000raw:".length),
    undecodableName: true,
  };
  const t: PasteTransport = {
    operation: "copy",
    sourceMode: "local",
    srcSession: null,
    destSession: "agent-dst",
    srcRemoteCopy: false,
    destRemoteCopy: false,
    destSftp: false,
    destQueueCapable: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(localListDir).mockResolvedValue([rawEntry, entry("ok.txt", "/src/f/ok.txt", 5)]);
  });

  it("uploads it by its bytes onto a session that keeps raw names", async () => {
    await pasteFolderTree({ ...t, destRawNames: true }, "/src/f", "/dst/f");
    expect(vi.mocked(sessionUpload).mock.calls.map((c) => [c[1], c[2]])).toEqual([
      [SRC_RAW, DST_RAW],
      ["/src/f/ok.txt", "/dst/f/ok.txt"],
    ]);
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });

  it("skips and reports it onto a session that does not", async () => {
    await pasteFolderTree(t, "/src/f", "/dst/f");
    expect(vi.mocked(sessionUpload).mock.calls.map((c) => c[2])).toEqual(["/dst/f/ok.txt"]);
    expect(ui.toast.failure).toHaveBeenCalledTimes(1);
  });
});

/**
 * A name that is not valid UTF-8, listed with its bytes by one session, is
 * copied by those bytes onto ANOTHER session that holds names as bytes (an
 * SFTP server or an agent host), and skipped and reported onto one that
 * does not (FTP, Docker) (#7946).
 */
describe("pasteFolderTree — session names that are not valid UTF-8 across sessions (#7946)", () => {
  /** `/src/f/caf\xE9.txt` and `/dst/f/caf\xE9.txt` as raw addresses. */
  const SRC_RAW = "\u0000raw:L3NyYy9mL2NhZukudHh0";
  const DST_RAW = "\u0000raw:L2RzdC9mL2NhZukudHh0";
  const rawEntry: FileEntry = {
    ...entry("caf�.txt", SRC_RAW, 5),
    rawPath: SRC_RAW.slice("\u0000raw:".length),
    undecodableName: true,
  };
  /** SFTP → SFTP on two different sessions: both ends stream. */
  const streamed: PasteTransport = {
    operation: "copy",
    sourceMode: "session",
    srcSession: "sftp-src",
    destSession: "sftp-dst",
    srcRemoteCopy: true,
    destRemoteCopy: true,
    destSftp: true,
    destQueueCapable: true,
  };
  /** An agent without ranged slices → SFTP: the byte round trip. */
  const byteCopy: PasteTransport = {
    ...streamed,
    srcSession: "agent-src",
    srcRemoteCopy: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sessionKeepsRawNames).mockResolvedValue(false);
    vi.mocked(sessionListFiles).mockResolvedValue([rawEntry, entry("ok.txt", "/src/f/ok.txt", 5)]);
  });

  it("streams it by its bytes onto another session that keeps raw names", async () => {
    await pasteFolderTree({ ...streamed, destRawNames: true }, "/src/f", "/dst/f");
    expect(vi.mocked(sessionCopyRemote).mock.calls.map((c) => c.slice(0, 4))).toEqual([
      ["sftp-src", SRC_RAW, "sftp-dst", DST_RAW],
      ["sftp-src", "/src/f/ok.txt", "sftp-dst", "/dst/f/ok.txt"],
    ]);
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });

  it("reads and writes it by its bytes when an end cannot stream", async () => {
    await pasteFolderTree({ ...byteCopy, destRawNames: true }, "/src/f", "/dst/f");
    expect(vi.mocked(sessionReadFile).mock.calls.map((c) => c.slice(0, 2))).toEqual([
      ["agent-src", SRC_RAW],
      ["agent-src", "/src/f/ok.txt"],
    ]);
    expect(vi.mocked(sessionWriteFile).mock.calls.map((c) => c.slice(0, 2))).toEqual([
      ["sftp-dst", DST_RAW],
      ["sftp-dst", "/dst/f/ok.txt"],
    ]);
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });

  it("skips and reports it onto a session that does not keep raw names", async () => {
    await pasteFolderTree(
      { ...streamed, destSession: "ftp-dst", destRemoteCopy: false, destSftp: false },
      "/src/f",
      "/dst/f"
    );
    expect(vi.mocked(sessionWriteFile).mock.calls.map((c) => c[1])).toEqual(["/dst/f/ok.txt"]);
    expect(vi.mocked(sessionCopyRemote)).not.toHaveBeenCalled();
    expect(ui.toast.failure).toHaveBeenCalledTimes(1);
    expect(vi.mocked(ui.toast.failure).mock.calls[0][0].title).toContain("caf�.txt");
  });

  it("keeps a cut's source when the name was skipped", async () => {
    await pasteFolderTree({ ...byteCopy, operation: "cut" }, "/src/f", "/dst/f");
    expect(vi.mocked(sessionDeleteFile)).not.toHaveBeenCalled();
    expect(ui.toast.failure).toHaveBeenCalledTimes(1);
  });

  it("probes the destination when continuing an interrupted cross-session paste", async () => {
    vi.mocked(getAllTabsAcrossGroupTrees).mockReturnValue([
      { id: "t1", sessionId: "sftp-src", connectionId: "c-src" } as unknown as TerminalTab,
      { id: "t2", sessionId: "sftp-dst", connectionId: "c-dst" } as unknown as TerminalTab,
    ]);
    vi.mocked(sessionKeepsRawNames).mockResolvedValue(true);
    vi.mocked(sessionSupportsRemoteCopy).mockResolvedValue(false);
    // The destination holds nothing yet: every file is copied again.
    vi.mocked(sessionListFiles).mockImplementation(async (_s, path) =>
      path === "/src/f" ? [rawEntry, entry("ok.txt", "/src/f/ok.txt", 5)] : []
    );
    await retryInterruptedFolderPaste({
      id: "p1",
      operation: "copy",
      source: { sessionId: "sftp-src", connectionId: "c-src", label: "src", path: "/src/f" },
      destination: { sessionId: "sftp-dst", connectionId: "c-dst", label: "dst", path: "/dst/f" },
      startedAtMs: 1,
    });
    expect(vi.mocked(sessionKeepsRawNames)).toHaveBeenCalledWith("sftp-dst");
    expect(vi.mocked(sessionWriteFile).mock.calls.map((c) => c[1])).toContain(DST_RAW);
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });
});

describe("folder paste groups (#9133)", () => {
  it("files every streamed copy of one folder paste under one group", async () => {
    const { seedTransferQueueRow } = await import("./transferFeedback");
    vi.mocked(sessionListFiles).mockImplementation(async (id, path) =>
      id === "sftp-src" && path === "/src/site"
        ? [entry("a.txt", "/src/site/a.txt", 5), entry("b.txt", "/src/site/b.txt", 5)]
        : []
    );
    vi.mocked(sessionCopyRemote).mockImplementation(async (_s, _p, _d, _dp, _o, onRegistered) => {
      onRegistered?.("remote-1");
      return 5;
    });

    await pasteFolderTree(
      {
        operation: "copy",
        sourceMode: "session",
        srcSession: "sftp-src",
        destSession: "sftp-dst",
        srcRemoteCopy: true,
        destRemoteCopy: true,
        destSftp: true,
        destQueueCapable: true,
      },
      "/src/site",
      "/dst/site"
    );

    const groups = vi.mocked(seedTransferQueueRow).mock.calls.map(([seed]) => seed.group);
    expect(groups).toHaveLength(2);
    // The source is listed whole first, so every file carries the planned
    // totals from the first one on (#9215).
    expect(groups[0]).toEqual({
      id: expect.any(String),
      name: "site",
      destination: "/dst/site",
      totalFiles: 2,
      totalBytes: 10,
    });
    expect(groups[1]).toEqual(groups[0]);
  });
});

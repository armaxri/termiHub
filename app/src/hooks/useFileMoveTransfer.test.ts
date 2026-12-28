import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import React from "react";

vi.mock("@/services/api", () => ({
  localListDir: vi.fn(() => Promise.resolve([])),
  sessionListFiles: vi.fn(() => Promise.resolve([])),
  sessionUploadReplacePreview: vi.fn(() => Promise.resolve("unknown")),
}));

vi.mock("@/components/ui", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

const durableInfo = vi.fn();
vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
  frontendDurableInfo: (...args: unknown[]) => durableInfo(...args),
}));

const platform = vi.hoisted(() => ({ mac: false }));
vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  isMac: () => platform.mac,
  isWindows: () => false,
}));

let mockClipboard: FileClipboard | null = null;
vi.mock("@/store/fileBrowsersBridge", () => ({
  currentFileBrowsersView: () => ({ clipboard: mockClipboard }),
}));

import { toast } from "@/components/ui";

/** A refused drop is a slip: a short warning kept out of the history (#9501). */
const SLIP = { duration: 4000, history: false };
import { RAW_DIR, RAW_DIR_SHOWN, RAW_FILE } from "@/test/rawAddressFixture";
import { localListDir, sessionListFiles, sessionUploadReplacePreview } from "@/services/api";
import type { FileEntry } from "@/types/connection";
import type { FileClipboard } from "@/store/appStore";
import type { PasteOptions } from "@/utils/fileDragMove";
import {
  REPLACE_PREVIEW_TIMEOUT_MS,
  useFileMoveTransfer,
  type FileMoveTransfer,
  type FileWriteRequest,
  type UseFileMoveTransferArgs,
} from "./useFileMoveTransfer";

function entry(path: string, isDirectory = false, writable: boolean | null = null): FileEntry {
  return {
    name: path.split("/").pop() ?? path,
    path,
    isDirectory,
    size: 0,
    modified: "",
    permissions: null,
    writable,
  };
}

describe("useFileMoveTransfer", () => {
  let container: HTMLDivElement;
  let root: Root;
  let api: FileMoveTransfer;
  let pasteEntry: ReturnType<typeof vi.fn<(options?: PasteOptions) => Promise<void>>>;

  async function mount(args: Partial<UseFileMoveTransferArgs> = {}) {
    function Harness() {
      api = useFileMoveTransfer({
        mode: "local",
        sessionId: null,
        pasteEntry,
        ...args,
      });
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
    });
  }

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    pasteEntry = vi.fn<(options?: PasteOptions) => Promise<void>>(() => Promise.resolve());
    mockClipboard = null;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("moves a local entry into a folder as a one-shot cut clipboard", async () => {
    await mount();
    const f = entry("/home/u/a.txt");
    await act(async () => {
      await api.requestTransfer([f], "/home/u/docs", "move");
    });
    expect(localListDir).toHaveBeenCalledWith("/home/u/docs");
    expect(pasteEntry).toHaveBeenCalledWith({
      clipboard: {
        entries: [f],
        operation: "cut",
        sourceMode: "local",
        sourcePath: "/home/u",
        terminalSessionId: null,
      },
      destDir: "/home/u/docs",
      verb: "Move",
    });
    // The pane's paste owns the loading → success/error toast; the engine must
    // not add a second one (#3458).
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.loading).not.toHaveBeenCalled();
  });

  it("copies (Alt/Option drop) with a copy clipboard", async () => {
    await mount();
    const f = entry("/home/u/a.txt");
    await act(async () => {
      await api.requestTransfer([f], "/home/u/docs", "copy");
    });
    expect(pasteEntry.mock.calls[0][0]?.clipboard?.operation).toBe("copy");
    expect(pasteEntry.mock.calls[0][0]?.verb).toBe("Copy");
  });

  it("routes a session move through the session's paste with its session id", async () => {
    await mount({ mode: "session", sessionId: "ssh-1" });
    const f = entry("/srv/a.txt");
    await act(async () => {
      await api.requestTransfer([f], "/srv/sub", "move");
    });
    expect(sessionListFiles).toHaveBeenCalledWith("ssh-1", "/srv/sub");
    expect(pasteEntry.mock.calls[0][0]?.clipboard).toMatchObject({
      sourceMode: "session",
      terminalSessionId: "ssh-1",
      operation: "cut",
    });
  });

  it("refuses moving a folder into its own descendant without touching the filesystem", async () => {
    await mount();
    const d = entry("/home/u/docs", true);
    await act(async () => {
      await api.requestTransfer([d], "/home/u/docs/sub", "move");
    });
    expect(toast.warning).toHaveBeenCalledWith(`Couldn't move “docs” into itself`, SLIP);
    expect(toast.error).not.toHaveBeenCalled();
    expect(localListDir).not.toHaveBeenCalled();
    expect(pasteEntry).not.toHaveBeenCalled();
  });

  it("refuses a read-only destination folder", async () => {
    await mount({ mode: "session", sessionId: "ftp-1" });
    const dest = entry("/pub/locked", true, false);
    await act(async () => {
      await api.requestTransfer([entry("/pub/a.txt")], dest.path, "move", dest);
    });
    expect(toast.warning).toHaveBeenCalledWith(
      `Couldn't move into “locked”: it is read-only`,
      SLIP
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(pasteEntry).not.toHaveBeenCalled();
  });

  it("asks before replacing an existing name, then runs on confirm", async () => {
    vi.mocked(localListDir).mockResolvedValueOnce([entry("/home/u/docs/a.txt")]);
    await mount();
    const f = entry("/home/u/a.txt");
    await act(async () => {
      await api.requestTransfer([f], "/home/u/docs", "move");
    });
    expect(pasteEntry).not.toHaveBeenCalled();
    expect(api.pendingConflict).toMatchObject({ conflicts: ["a.txt"], destDir: "/home/u/docs" });
    await act(async () => {
      await api.confirmConflict();
    });
    expect(pasteEntry).toHaveBeenCalledTimes(1);
    expect(api.pendingConflict).toBeNull();
  });

  it("names the folders a copy merges into, not those a move meets (#9132)", async () => {
    const listing = [entry("/home/u/docs/a.txt"), entry("/home/u/docs/projects", true)];
    const sources = [entry("/home/u/a.txt"), entry("/home/u/projects", true)];
    vi.mocked(localListDir).mockResolvedValueOnce(listing);
    await mount();
    await act(async () => {
      await api.requestTransfer(sources, "/home/u/docs", "copy");
    });
    expect(api.pendingConflict).toMatchObject({
      conflicts: ["a.txt", "projects"],
      folders: ["projects"],
    });
    act(() => api.cancelConflict());
    vi.mocked(localListDir).mockResolvedValueOnce(listing);
    await act(async () => {
      await api.requestTransfer(sources, "/home/u/docs", "move");
    });
    expect(api.pendingConflict).toMatchObject({ conflicts: ["a.txt", "projects"] });
    expect(api.pendingConflict).not.toHaveProperty("folders", expect.anything());
  });

  it("only a confirmed Replace lets the transfer replace a file (#7734)", async () => {
    vi.mocked(localListDir).mockResolvedValueOnce([]);
    await mount();
    await act(async () => {
      await api.requestTransfer([entry("/home/u/b.txt")], "/home/u/docs", "copy");
    });
    expect(pasteEntry.mock.calls[0][0]).not.toHaveProperty("overwrite");

    vi.mocked(localListDir).mockResolvedValueOnce([entry("/home/u/docs/a.txt")]);
    await act(async () => {
      await api.requestTransfer([entry("/home/u/a.txt")], "/home/u/docs", "copy");
    });
    await act(async () => {
      await api.confirmConflict();
    });
    expect(pasteEntry.mock.calls[1][0]).toMatchObject({ overwrite: true });
  });

  it("asks before a name that differs only in case replaces a local file (#7728)", async () => {
    platform.mac = true;
    try {
      vi.mocked(localListDir).mockResolvedValueOnce([entry("/home/u/docs/README.md")]);
      await mount();
      await act(async () => {
        await api.requestTransfer([entry("/home/u/Readme.md")], "/home/u/docs", "copy");
      });
      expect(pasteEntry).not.toHaveBeenCalled();
      expect(api.pendingConflict).toMatchObject({ conflicts: ["Readme.md"] });
      await act(async () => {
        await api.confirmConflict();
      });
      // The confirmed copy replaces the file that is there, under its own name.
      expect(pasteEntry).toHaveBeenCalledWith(
        expect.objectContaining({ destNames: { "/home/u/Readme.md": "README.md" } })
      );
    } finally {
      platform.mac = false;
    }
  });

  it("keeps names that differ only in case apart in a session pane", async () => {
    vi.mocked(sessionListFiles).mockResolvedValueOnce([entry("/srv/docs/README.md")]);
    await mount({ mode: "session", sessionId: "s1" });
    await act(async () => {
      await api.requestTransfer([entry("/srv/Readme.md")], "/srv/docs", "copy");
    });
    expect(api.pendingConflict).toBeNull();
    expect(pasteEntry).toHaveBeenCalledTimes(1);
  });

  it("drops the request when the conflict prompt is cancelled", async () => {
    vi.mocked(localListDir).mockResolvedValueOnce([entry("/home/u/docs/a.txt")]);
    await mount();
    await act(async () => {
      await api.requestTransfer([entry("/home/u/a.txt")], "/home/u/docs", "move");
    });
    act(() => api.cancelConflict());
    expect(api.pendingConflict).toBeNull();
    expect(pasteEntry).not.toHaveBeenCalled();
  });

  it("asks for confirmation when the destination cannot be listed", async () => {
    vi.mocked(localListDir).mockRejectedValueOnce(new Error("EACCES"));
    await mount();
    await act(async () => {
      await api.requestTransfer([entry("/home/u/a.txt")], "/home/u/docs", "move");
    });
    expect(api.pendingConflict?.conflicts).toBeNull();
    expect(pasteEntry).not.toHaveBeenCalled();
  });

  it("does nothing for a drop into the entry's current folder", async () => {
    await mount();
    await act(async () => {
      await api.requestTransfer([entry("/home/u/a.txt")], "/home/u", "move");
    });
    expect(localListDir).not.toHaveBeenCalled();
    expect(pasteEntry).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    // Silent in the UI, but never silent in termihub.log (#4110).
    expect(durableInfo).toHaveBeenCalledWith(
      "file_browser",
      "move into /home/u skipped: every entry already lives there"
    );
  });

  describe("requestPaste — the plain Paste (#3458)", () => {
    function clip(overrides: Partial<FileClipboard> & { entries: FileEntry[] }): FileClipboard {
      return {
        operation: "copy",
        sourceMode: "local",
        sourcePath: "/src",
        terminalSessionId: null,
        ...overrides,
      };
    }

    it("does nothing with an empty clipboard", async () => {
      await mount();
      await act(async () => {
        await api.requestPaste("/home/u");
      });
      expect(localListDir).not.toHaveBeenCalled();
      expect(pasteEntry).not.toHaveBeenCalled();
    });

    it("pastes the user clipboard into the folder after a conflict check", async () => {
      mockClipboard = clip({ entries: [entry("/src/a.txt")] });
      await mount();
      await act(async () => {
        await api.requestPaste("/home/u");
      });
      expect(localListDir).toHaveBeenCalledWith("/home/u");
      // No one-shot clipboard: the pane pastes (and on cut clears) the user's own.
      expect(pasteEntry).toHaveBeenCalledWith({ destDir: "/home/u" });
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("confirms a name clash before a session paste, then pastes the user clipboard", async () => {
      vi.mocked(sessionListFiles).mockResolvedValueOnce([entry("/srv/a.txt")]);
      mockClipboard = clip({ entries: [entry("/src/a.txt")] });
      await mount({ mode: "session", sessionId: "ssh-1" });
      await act(async () => {
        await api.requestPaste("/srv");
      });
      expect(sessionListFiles).toHaveBeenCalledWith("ssh-1", "/srv");
      expect(api.pendingConflict).toMatchObject({
        conflicts: ["a.txt"],
        destDir: "/srv",
        fromClipboard: true,
      });
      expect(pasteEntry).not.toHaveBeenCalled();
      await act(async () => {
        await api.confirmConflict();
      });
      // The confirmed Replace reaches the transfer legs (#7734).
      expect(pasteEntry).toHaveBeenCalledWith({ destDir: "/srv", overwrite: true });
    });

    it("cancelling the conflict prompt pastes nothing", async () => {
      vi.mocked(localListDir).mockResolvedValueOnce([entry("/home/u/a.txt")]);
      mockClipboard = clip({ entries: [entry("/src/a.txt")] });
      await mount();
      await act(async () => {
        await api.requestPaste("/home/u");
      });
      act(() => api.cancelConflict());
      expect(pasteEntry).not.toHaveBeenCalled();
    });

    it("refuses a same-session cut of a folder into its own subtree", async () => {
      mockClipboard = clip({
        entries: [entry("/srv/app", true)],
        operation: "cut",
        sourceMode: "session",
        terminalSessionId: "ssh-1",
      });
      await mount({ mode: "session", sessionId: "ssh-1" });
      await act(async () => {
        await api.requestPaste("/srv/app/sub");
      });
      expect(toast.warning).toHaveBeenCalledWith(`Couldn't move “app” into itself`, SLIP);
      expect(toast.error).not.toHaveBeenCalled();
      expect(sessionListFiles).not.toHaveBeenCalled();
      expect(pasteEntry).not.toHaveBeenCalled();
    });

    it("skips the into-self guard across filesystems (local → session upload)", async () => {
      // "/srv" locally and "/srv/sub" remotely are unrelated paths.
      mockClipboard = clip({ entries: [entry("/srv", true)], sourcePath: "/" });
      await mount({ mode: "session", sessionId: "ssh-1" });
      await act(async () => {
        await api.requestPaste("/srv/sub");
      });
      expect(toast.error).not.toHaveBeenCalled();
      expect(pasteEntry).toHaveBeenCalledWith({ destDir: "/srv/sub" });
    });

    it("tells the user when the items are already in this folder", async () => {
      mockClipboard = clip({ entries: [entry("/home/u/a.txt")], operation: "cut" });
      await mount();
      await act(async () => {
        await api.requestPaste("/home/u");
      });
      expect(toast.info).toHaveBeenCalledWith("“a.txt” is already in /home/u");
      expect(pasteEntry).not.toHaveBeenCalled();
    });

    it("names a raw folder by its text when the items are already in it (#7867)", async () => {
      const file = { ...entry(RAW_FILE), name: "notes.txt" };
      mockClipboard = clip({ entries: [file], operation: "cut", sourcePath: RAW_DIR });
      await mount();
      await act(async () => {
        await api.requestPaste(RAW_DIR);
      });
      expect(toast.info).toHaveBeenCalledWith(`“notes.txt” is already in ${RAW_DIR_SHOWN}`);
      expect(pasteEntry).not.toHaveBeenCalled();
    });

    it("pastes a remote clipboard into a local folder after a conflict check (#3563)", async () => {
      // "/home/u" remotely and locally are unrelated paths: no into-self guard.
      mockClipboard = clip({
        entries: [entry("/home/u", true)],
        operation: "cut",
        sourceMode: "session",
        terminalSessionId: "ssh-1",
      });
      await mount();
      await act(async () => {
        await api.requestPaste("/home/u");
      });
      expect(toast.error).not.toHaveBeenCalled();
      expect(localListDir).toHaveBeenCalledWith("/home/u");
      expect(pasteEntry).toHaveBeenCalledWith({ destDir: "/home/u" });
    });

    it("confirms a name clash before a remote → local paste", async () => {
      vi.mocked(localListDir).mockResolvedValueOnce([entry("/home/u/a.txt")]);
      mockClipboard = clip({
        entries: [entry("/srv/a.txt")],
        sourceMode: "session",
        terminalSessionId: "ssh-1",
      });
      await mount();
      await act(async () => {
        await api.requestPaste("/home/u");
      });
      expect(api.pendingConflict).toMatchObject({ conflicts: ["a.txt"], fromClipboard: true });
      expect(pasteEntry).not.toHaveBeenCalled();
    });

    it("does nothing for a session pane that has no live session", async () => {
      mockClipboard = clip({ entries: [entry("/src/a.txt")] });
      await mount({ mode: "session", sessionId: null });
      await act(async () => {
        await api.requestPaste("/srv");
      });
      expect(localListDir).not.toHaveBeenCalled();
      expect(pasteEntry).not.toHaveBeenCalled();
    });
  });

  describe("requestWrite — rename / upload / New File (#5157)", () => {
    type Run = (name: string, overwrite: boolean) => Promise<void>;
    let run: ReturnType<typeof vi.fn<Run>>;

    beforeEach(() => {
      run = vi.fn<Run>(() => Promise.resolve());
    });

    /** Start a request without awaiting it (a conflict keeps it pending). */
    async function start(
      req: Partial<FileWriteRequest> & Pick<FileWriteRequest, "verb" | "name">
    ): Promise<{ done: Promise<void>; settled: () => boolean }> {
      let settled = false;
      let done!: Promise<void>;
      await act(async () => {
        done = api
          .requestWrite({ destDir: "/home/u", run, ...req } as FileWriteRequest)
          .then(() => {
            settled = true;
          });
      });
      return { done, settled: () => settled };
    }

    for (const verb of ["Rename", "Upload", "Create"] as const) {
      it(`${verb}: runs at once without a prompt when the name is free`, async () => {
        vi.mocked(localListDir).mockResolvedValueOnce([entry("/home/u/other.txt")]);
        await mount();
        const onDone = vi.fn();
        const { done } = await start({ verb, name: "a.txt", onDone });
        await done;
        expect(run).toHaveBeenCalledWith("a.txt", false);
        expect(onDone).toHaveBeenCalledWith("a.txt");
        expect(api.pendingConflict).toBeNull();
      });

      it(`${verb}: asks before replacing an existing name, then replaces on confirm`, async () => {
        vi.mocked(localListDir).mockResolvedValueOnce([entry("/home/u/a.txt")]);
        await mount();
        const { done, settled } = await start({ verb, name: "a.txt" });
        expect(run).not.toHaveBeenCalled();
        expect(api.pendingConflict).toMatchObject({
          kind: "write",
          verb,
          name: "a.txt",
          conflicts: ["a.txt"],
          destDir: "/home/u",
        });
        expect(settled()).toBe(false);
        await act(async () => {
          await api.confirmConflict();
        });
        await done;
        expect(run).toHaveBeenCalledWith("a.txt", true);
        expect(api.pendingConflict).toBeNull();
      });

      it(`${verb}: Cancel / Skip writes nothing`, async () => {
        vi.mocked(localListDir).mockResolvedValueOnce([entry("/home/u/a.txt")]);
        await mount();
        const { done } = await start({ verb, name: "a.txt" });
        act(() => api.cancelConflict());
        await done;
        expect(run).not.toHaveBeenCalled();
        expect(api.pendingConflict).toBeNull();
      });
    }

    it("Upload: Keep Both writes under a free name without overwriting", async () => {
      vi.mocked(localListDir).mockResolvedValueOnce([
        entry("/home/u/report.txt"),
        entry("/home/u/report (1).txt"),
      ]);
      await mount();
      const { done } = await start({ verb: "Upload", name: "report.txt", allowKeepBoth: true });
      expect(api.pendingConflict).toMatchObject({ keepBothName: "report (2).txt" });
      await act(async () => {
        await api.keepBothConflict();
      });
      await done;
      expect(run).toHaveBeenCalledWith("report (2).txt", false);
      expect(run).toHaveBeenCalledTimes(1);
    });

    it("offers no Keep Both name unless the request allows it", async () => {
      vi.mocked(localListDir).mockResolvedValueOnce([entry("/home/u/a.txt")]);
      await mount();
      await start({ verb: "Rename", name: "a.txt" });
      expect(api.pendingConflict).toMatchObject({ keepBothName: null });
    });

    it("Upload: carries the existing and the new copy's size and date (#6621)", async () => {
      vi.mocked(localListDir).mockResolvedValueOnce([
        { ...entry("/home/u/a.txt"), size: 1834, modified: "2026-10-01T12:00:00Z" },
      ]);
      await mount();
      const incoming = { size: 2048, modified: "2026-11-15T09:30:00Z" };
      await start({ verb: "Upload", name: "a.txt", allowKeepBoth: true, incoming });
      expect(api.pendingConflict).toMatchObject({
        existing: { size: 1834, modified: "2026-10-01T12:00:00Z" },
        incoming,
      });
    });

    it("Upload: each per-item prompt of a batch carries both copies' details (#6621)", async () => {
      vi.mocked(localListDir).mockResolvedValueOnce([
        { ...entry("/home/u/a.txt"), size: 10, modified: "2026-10-01T12:00:00Z" },
        { ...entry("/home/u/b.txt"), size: 20, modified: "2026-10-02T12:00:00Z" },
      ]);
      await mount();
      const request = (name: string, size: number) =>
        ({
          verb: "Upload",
          destDir: "/home/u",
          name,
          allowKeepBoth: true,
          incoming: { size, modified: "2026-11-15T09:30:00Z" },
          run,
        }) as FileWriteRequest;
      let done!: Promise<void>;
      await act(async () => {
        done = api.requestWriteBatch([request("a.txt", 11), request("b.txt", 21)]);
      });
      expect(api.pendingConflict).toMatchObject({ kind: "batch" });
      act(() => api.answerBatch({ choice: "perItem" }));
      await act(async () => {});
      expect(api.pendingConflict).toMatchObject({
        name: "a.txt",
        existing: { size: 10 },
        incoming: { size: 11 },
      });
      act(() => api.answerBatch({ choice: "skip" }));
      await act(async () => {});
      expect(api.pendingConflict).toMatchObject({
        name: "b.txt",
        existing: { size: 20, modified: "2026-10-02T12:00:00Z" },
        incoming: { size: 21 },
      });
      act(() => api.answerBatch({ choice: "skip" }));
      await done;
      expect(run).not.toHaveBeenCalled();
    });

    it("Upload: marks a folder onto an existing folder as a merge (#9132)", async () => {
      vi.mocked(localListDir).mockResolvedValueOnce([entry("/home/u/projects", true)]);
      await mount();
      await start({ verb: "Upload", name: "projects", isDirectory: true, allowKeepBoth: true });
      expect(api.pendingConflict).toMatchObject({ name: "projects", mergesFolder: true });
    });

    it("Upload: a file, a folder onto a file and a folder rename are no merge (#9132)", async () => {
      vi.mocked(localListDir).mockResolvedValueOnce([entry("/home/u/a.txt")]);
      await mount();
      await start({ verb: "Upload", name: "a.txt" });
      expect(api.pendingConflict).not.toHaveProperty("mergesFolder");
      act(() => api.cancelConflict());
      vi.mocked(localListDir).mockResolvedValueOnce([entry("/home/u/projects")]);
      await start({ verb: "Upload", name: "projects", isDirectory: true });
      expect(api.pendingConflict).not.toHaveProperty("mergesFolder");
      act(() => api.cancelConflict());
      vi.mocked(localListDir).mockResolvedValueOnce([entry("/home/u/projects", true)]);
      await start({ verb: "Rename", name: "projects", isDirectory: true });
      expect(api.pendingConflict).not.toHaveProperty("mergesFolder");
    });

    it("Upload: a batch names the folders it merges into (#9132)", async () => {
      vi.mocked(localListDir).mockResolvedValueOnce([
        entry("/home/u/a.txt"),
        entry("/home/u/projects", true),
      ]);
      await mount();
      const request = (name: string, isDirectory = false) =>
        ({ verb: "Upload", destDir: "/home/u", name, isDirectory, run }) as FileWriteRequest;
      let done!: Promise<void>;
      await act(async () => {
        done = api.requestWriteBatch([request("a.txt"), request("projects", true)]);
      });
      expect(api.pendingConflict).toMatchObject({
        kind: "batch",
        conflicts: ["a.txt", "projects"],
        folders: ["projects"],
      });
      act(() => api.answerBatch({ choice: "cancel" }));
      await done;
    });

    it("checks a session pane's folder through the session listing", async () => {
      vi.mocked(sessionListFiles).mockResolvedValueOnce([entry("/srv/a.txt")]);
      await mount({ mode: "session", sessionId: "s1" });
      await start({ verb: "Upload", name: "a.txt", destDir: "/srv" });
      expect(sessionListFiles).toHaveBeenCalledWith("s1", "/srv");
      expect(api.pendingConflict).toMatchObject({ verb: "Upload", conflicts: ["a.txt"] });
    });

    it("asks when the folder cannot be listed", async () => {
      vi.mocked(localListDir).mockRejectedValueOnce(new Error("EACCES"));
      await mount();
      await start({ verb: "Create", name: "a.txt" });
      expect(run).not.toHaveBeenCalled();
      expect(api.pendingConflict).toMatchObject({ verb: "Create", conflicts: null });
    });

    it("re-opens the prompt when the no-clobber write loses a race", async () => {
      vi.mocked(localListDir).mockResolvedValueOnce([]);
      run.mockRejectedValueOnce("IO error: /home/u/a.txt already exists");
      await mount();
      const onError = vi.fn();
      const { done, settled } = await start({ verb: "Rename", name: "a.txt", onError });
      expect(onError).not.toHaveBeenCalled();
      expect(api.pendingConflict).toMatchObject({ verb: "Rename", conflicts: ["a.txt"] });
      expect(settled()).toBe(false);
      await act(async () => {
        await api.confirmConflict();
      });
      await done;
      expect(run).toHaveBeenLastCalledWith("a.txt", true);
    });

    it("reports any other failure through onError", async () => {
      vi.mocked(localListDir).mockResolvedValueOnce([]);
      run.mockRejectedValueOnce(new Error("permission denied"));
      await mount();
      const onError = vi.fn();
      const onDone = vi.fn();
      const { done } = await start({ verb: "Create", name: "a.txt", onError, onDone });
      await done;
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onDone).not.toHaveBeenCalled();
      expect(api.pendingConflict).toBeNull();
    });

    describe("the in-place replace warning (#9214)", () => {
      const session = { mode: "session" as const, sessionId: "s1" };

      async function uploadOverReport(verb: FileWriteRequest["verb"] = "Upload") {
        vi.mocked(sessionListFiles).mockResolvedValueOnce([entry("/srv/report.pdf")]);
        await mount(session);
        return start({ verb, name: "report.pdf", destDir: "/srv", allowKeepBoth: true });
      }

      it("asks the session's replace preview and marks an in-place replace", async () => {
        vi.mocked(sessionUploadReplacePreview).mockResolvedValueOnce("inPlace");
        await uploadOverReport();
        expect(sessionUploadReplacePreview).toHaveBeenCalledWith("s1", "/srv/report.pdf");
        expect(api.pendingConflict).toMatchObject({ name: "report.pdf", inPlace: true });
      });

      for (const answer of ["staged", "unknown"] as const) {
        it(`does not mark a replace the preview answers ${answer}`, async () => {
          vi.mocked(sessionUploadReplacePreview).mockResolvedValueOnce(answer);
          await uploadOverReport();
          expect(api.pendingConflict).toMatchObject({ name: "report.pdf" });
          expect(api.pendingConflict).not.toHaveProperty("inPlace");
        });
      }

      it("asks without the warning when the preview fails", async () => {
        vi.mocked(sessionUploadReplacePreview).mockRejectedValueOnce(new Error("gone"));
        await uploadOverReport();
        expect(api.pendingConflict).toMatchObject({ name: "report.pdf" });
        expect(api.pendingConflict).not.toHaveProperty("inPlace");
      });

      it("asks without the warning when the preview does not answer in time", async () => {
        vi.useFakeTimers();
        try {
          vi.mocked(sessionUploadReplacePreview).mockReturnValueOnce(new Promise(() => {}));
          await uploadOverReport();
          expect(api.pendingConflict).toBeNull();
          await act(async () => {
            await vi.advanceTimersByTimeAsync(REPLACE_PREVIEW_TIMEOUT_MS);
          });
          expect(api.pendingConflict).toMatchObject({ name: "report.pdf" });
          expect(api.pendingConflict).not.toHaveProperty("inPlace");
        } finally {
          vi.useRealTimers();
        }
      });

      it("only asks for an upload into the session", async () => {
        await uploadOverReport("Rename");
        expect(api.pendingConflict).toMatchObject({ name: "report.pdf" });
        expect(sessionUploadReplacePreview).not.toHaveBeenCalled();
      });

      it("marks a batch's per-file prompt too", async () => {
        vi.mocked(sessionListFiles).mockResolvedValueOnce([entry("/srv/report.pdf")]);
        vi.mocked(sessionUploadReplacePreview).mockResolvedValueOnce("inPlace");
        await mount(session);
        const request = (name: string) =>
          ({ verb: "Upload", destDir: "/srv", name, allowKeepBoth: true, run }) as FileWriteRequest;
        await act(async () => {
          void api.requestWriteBatch([request("report.pdf"), request("new.pdf")]);
        });
        expect(api.pendingConflict).toMatchObject({
          name: "report.pdf",
          inPlace: true,
          batch: { index: 1, total: 1 },
        });
      });

      describe("the multi-file question (#9741)", () => {
        const request = (name: string, verb: FileWriteRequest["verb"] = "Upload") =>
          ({ verb, destDir: "/srv", name, allowKeepBoth: true, run }) as FileWriteRequest;

        async function uploadOverBoth(verb: FileWriteRequest["verb"] = "Upload") {
          vi.mocked(sessionListFiles).mockResolvedValueOnce([
            entry("/srv/a.pdf"),
            entry("/srv/b.pdf"),
          ]);
          await mount(session);
          await act(async () => {
            void api.requestWriteBatch([request("a.pdf", verb), request("b.pdf", verb)]);
          });
        }

        it("marks the batch question when the server replaces in place", async () => {
          vi.mocked(sessionUploadReplacePreview).mockResolvedValue("inPlace");
          await uploadOverBoth();
          expect(api.pendingConflict).toMatchObject({ kind: "batch", inPlace: true });
          // Asked once for the batch: the answer is the server's, not the file's.
          expect(sessionUploadReplacePreview).toHaveBeenCalledTimes(1);
          expect(sessionUploadReplacePreview).toHaveBeenCalledWith("s1", "/srv/a.pdf");
        });

        it("marks a transfer view's copy to the remote too", async () => {
          vi.mocked(sessionUploadReplacePreview).mockResolvedValue("inPlace");
          await uploadOverBoth("Copy");
          expect(api.pendingConflict).toMatchObject({ kind: "batch", inPlace: true });
        });

        it("stays unmarked on a server that swaps files safely", async () => {
          vi.mocked(sessionUploadReplacePreview).mockResolvedValue("staged");
          await uploadOverBoth();
          expect(api.pendingConflict).toMatchObject({ kind: "batch" });
          expect(api.pendingConflict).not.toHaveProperty("inPlace");
        });

        it("does not ask for a batch that only merges folders", async () => {
          vi.mocked(sessionListFiles).mockResolvedValueOnce([
            entry("/srv/a", true),
            entry("/srv/b", true),
          ]);
          await mount(session);
          const folder = (name: string) => ({ ...request(name), isDirectory: true });
          await act(async () => {
            void api.requestWriteBatch([folder("a"), folder("b")]);
          });
          expect(api.pendingConflict).toMatchObject({ kind: "batch" });
          expect(api.pendingConflict).not.toHaveProperty("inPlace");
          expect(sessionUploadReplacePreview).not.toHaveBeenCalled();
        });
      });
    });
  });
});

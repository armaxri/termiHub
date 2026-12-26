import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import React from "react";

vi.mock("@/services/api", () => ({
  localListDir: vi.fn(() => Promise.resolve([])),
  sessionListFiles: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/components/ui", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
  frontendDurableInfo: vi.fn(),
}));

vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  isMac: () => false,
  isWindows: () => false,
}));

let mockClipboard: FileClipboard | null = null;
vi.mock("@/store/fileBrowsersBridge", () => ({
  currentFileBrowsersView: () => ({ clipboard: mockClipboard }),
}));

import { localListDir, sessionListFiles } from "@/services/api";
import type { FileEntry } from "@/types/connection";
import type { FileClipboard } from "@/store/appStore";
import {
  useFileMoveTransfer,
  type FileMoveTransfer,
  type FileWriteRequest,
  type UseFileMoveTransferArgs,
} from "./useFileMoveTransfer";
import { countMergeReplacements, MERGE_COUNT_LISTING_LIMIT } from "./folderMergeCount";

function entry(path: string, isDirectory = false): FileEntry {
  return {
    name: path.split("/").pop() ?? path,
    path,
    isDirectory,
    size: 0,
    modified: "",
    permissions: null,
    writable: null,
  };
}

/** A filesystem of folders by path, each listing its entries. */
type Tree = Record<string, FileEntry[]>;

/** List `tree`; a folder missing from it cannot be listed. */
function lister(tree: Tree) {
  return (dir: string) =>
    dir in tree ? Promise.resolve(tree[dir]) : Promise.reject(new Error(`no ${dir}`));
}

/**
 * `/home/u/projects` merged into `/home/u/docs/projects`: `a.txt` and
 * `sub/x.txt` are in both, so two files are replaced.
 */
const TREE: Tree = {
  "/home/u/docs": [entry("/home/u/docs/projects", true), entry("/home/u/docs/notes.txt")],
  "/home/u/projects": [
    entry("/home/u/projects/a.txt"),
    entry("/home/u/projects/b.txt"),
    entry("/home/u/projects/sub", true),
  ],
  "/home/u/docs/projects": [
    entry("/home/u/docs/projects/a.txt"),
    entry("/home/u/docs/projects/c.txt"),
    entry("/home/u/docs/projects/sub", true),
  ],
  "/home/u/projects/sub": [entry("/home/u/projects/sub/x.txt")],
  "/home/u/docs/projects/sub": [entry("/home/u/docs/projects/sub/x.txt")],
};

describe("countMergeReplacements (#9154)", () => {
  const list = lister(TREE);
  const pair = { source: "/home/u/projects", dest: "/home/u/docs/projects" };

  it("counts same-name files inside, at every depth both sides share", async () => {
    expect(await countMergeReplacements([pair], list, list)).toBe(2);
  });

  it("is 0 when the folders share no file names", async () => {
    const tree: Tree = {
      "/a/p": [entry("/a/p/new.txt")],
      "/b/p": [entry("/b/p/old.txt")],
    };
    expect(
      await countMergeReplacements([{ source: "/a/p", dest: "/b/p" }], lister(tree), lister(tree))
    ).toBe(0);
  });

  it("counts a file meeting a folder of the same name", async () => {
    const tree: Tree = { "/a/p": [entry("/a/p/x")], "/b/p": [entry("/b/p/x", true)] };
    expect(
      await countMergeReplacements([{ source: "/a/p", dest: "/b/p" }], lister(tree), lister(tree))
    ).toBe(1);
  });

  it("is unknown when a folder cannot be listed", async () => {
    const unlisted = () => Promise.resolve(null);
    expect(await countMergeReplacements([pair], lister(TREE), unlisted)).toBeNull();
  });

  it("is unknown past the listing limit", async () => {
    // A chain of nested folders both sides share, deeper than the limit.
    const deep = vi.fn((dir: string) => Promise.resolve([entry(`${dir}/d`, true)]));
    expect(await countMergeReplacements([{ source: "/a", dest: "/b" }], deep, deep)).toBeNull();
    expect(deep).toHaveBeenCalledTimes(MERGE_COUNT_LISTING_LIMIT);
  });
});

describe("useFileMoveTransfer merge counts and blocked moves (#9154)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let api: FileMoveTransfer;
  const pasteEntry = vi.fn(() => Promise.resolve());

  async function mount(args: Partial<UseFileMoveTransferArgs> = {}) {
    function Harness() {
      api = useFileMoveTransfer({ mode: "local", sessionId: null, pasteEntry, ...args });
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
    mockClipboard = null;
    vi.mocked(localListDir).mockImplementation(lister(TREE));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("a folder copy counts the files the merge replaces", async () => {
    await mount();
    await act(async () => {
      await api.requestTransfer([entry("/home/u/projects", true)], "/home/u/docs", "copy");
    });
    expect(api.pendingConflict).toMatchObject({ folders: ["projects"], replacedInside: 2 });
    expect(api.pendingConflict).not.toHaveProperty("blocked");
  });

  it("a move onto an existing folder is blocked, not merged", async () => {
    await mount();
    await act(async () => {
      await api.requestTransfer(
        [entry("/home/u/projects", true), entry("/home/u/notes.txt")],
        "/home/u/docs",
        "move"
      );
    });
    expect(api.pendingConflict).toMatchObject({
      conflicts: ["projects", "notes.txt"],
      blocked: ["projects"],
    });
    expect(api.pendingConflict).not.toHaveProperty("folders");
  });

  it("a cut pasted from a session merges (copy then delete) and counts", async () => {
    vi.mocked(sessionListFiles).mockImplementation((_s, dir) => lister(TREE)(dir));
    mockClipboard = {
      entries: [entry("/home/u/projects", true)],
      operation: "cut",
      sourceMode: "session",
      sourcePath: "/home/u",
      terminalSessionId: "s1",
    };
    await mount();
    await act(async () => {
      await api.requestPaste("/home/u/docs");
    });
    expect(sessionListFiles).toHaveBeenCalledWith("s1", "/home/u/projects");
    expect(api.pendingConflict).toMatchObject({ folders: ["projects"], replacedInside: 2 });
    expect(api.pendingConflict).not.toHaveProperty("blocked");
  });

  it("a cut pasted in the same folder tree is a rename, blocked onto a folder", async () => {
    mockClipboard = {
      entries: [entry("/home/u/projects", true)],
      operation: "cut",
      sourceMode: "local",
      sourcePath: "/home/u",
    };
    await mount();
    await act(async () => {
      await api.requestPaste("/home/u/docs");
    });
    expect(api.pendingConflict).toMatchObject({ blocked: ["projects"] });
  });

  const run = vi.fn(() => Promise.resolve());
  async function write(req: Partial<FileWriteRequest>) {
    await act(async () => {
      void api.requestWrite({
        verb: "Upload",
        destDir: "/home/u/docs",
        name: "projects",
        isDirectory: true,
        run,
        ...req,
      } as FileWriteRequest);
    });
  }

  it("a folder upload that names its source counts what it replaces", async () => {
    await mount();
    await write({ source: { path: "/home/u/projects", sessionId: null } });
    expect(api.pendingConflict).toMatchObject({ mergesFolder: true, replacedInside: 2 });
  });

  it("a folder upload without its source leaves the count unknown", async () => {
    await mount();
    await write({});
    expect(api.pendingConflict).toMatchObject({ mergesFolder: true, replacedInside: null });
  });

  it("a rename onto an existing folder is blocked", async () => {
    await mount();
    await write({ verb: "Rename" });
    expect(api.pendingConflict).toMatchObject({ kind: "write", blocked: true });
    expect(api.pendingConflict).not.toHaveProperty("mergesFolder");
  });

  it("a rename onto an existing file is not blocked", async () => {
    await mount();
    await write({ verb: "Rename", name: "notes.txt", isDirectory: false });
    expect(api.pendingConflict).not.toHaveProperty("blocked");
  });

  it("a batch counts what its folder merges replace", async () => {
    await mount();
    const request = (name: string, isDirectory = false): FileWriteRequest => ({
      verb: "Upload",
      destDir: "/home/u/docs",
      name,
      isDirectory,
      run,
      ...(isDirectory && { source: { path: `/home/u/${name}`, sessionId: null } }),
    });
    let done!: Promise<void>;
    await act(async () => {
      done = api.requestWriteBatch([request("projects", true), request("notes.txt")]);
    });
    expect(api.pendingConflict).toMatchObject({
      kind: "batch",
      folders: ["projects"],
      replacedInside: 2,
    });
    act(() => api.answerBatch({ choice: "cancel" }));
    await done;
  });
});

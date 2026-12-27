import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { RAW_DIR, RAW_DIR_SHOWN, rawPathOf } from "@/test/rawAddressFixture";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve()),
  removeConnection: vi.fn(() => Promise.resolve()),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
  getSettings: vi.fn(() =>
    Promise.resolve({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(() => Promise.resolve([])),
  localMkdir: vi.fn(() => Promise.resolve()),
  localDelete: vi.fn(() => Promise.resolve()),
  localRename: vi.fn(() => Promise.resolve()),
  localSetPermissions: vi.fn(() => Promise.resolve()),
  localWriteFile: vi.fn(() => Promise.resolve()),
  localCopyStart: vi.fn(() => Promise.resolve(false)),
  LOCAL_TRANSFER_SESSION: "local",
  TransferTerminalError: class TransferTerminalError extends Error {},
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  vscodeOpenLocal: vi.fn(() => Promise.resolve()),
  sftpDownload: vi.fn(() => Promise.resolve()),
  // Session → local paste (#3563) runs through the shared pane-transfer engine.
  sessionSupportsTransferQueue: vi.fn(() => Promise.resolve(true)),
  sessionDownload: vi.fn(() => Promise.resolve(1)),
  sessionReadFile: vi.fn(() => Promise.resolve(new Uint8Array([7]))),
  sessionListFiles: vi.fn(() => Promise.resolve([])),
  sessionDeleteFile: vi.fn(() => Promise.resolve()),
  sessionMkdir: vi.fn(() => Promise.resolve()),
  sessionUpload: vi.fn(() => Promise.resolve(1)),
  sessionWriteFile: vi.fn(() => Promise.resolve()),
  sessionUploadLocalFile: vi.fn(() => Promise.resolve()),
  sessionDownloadToLocalFile: vi.fn(() => Promise.resolve()),
  // A session → local folder paste is recorded in the interrupted-paste manifest (#3912).
  folderPasteBegin: vi.fn(() => Promise.resolve("paste-1")),
  folderPasteEnd: vi.fn(() => Promise.resolve()),
  folderPasteLinkTransfer: vi.fn(() => Promise.resolve()),
  sessionCopy: vi.fn(() => Promise.resolve()),
  sessionCopyRemote: vi.fn(() => Promise.resolve(0)),
  sessionHasExecCapability: vi.fn(() => Promise.resolve()),
  sessionRenameFile: vi.fn(() => Promise.resolve()),
  sessionSupportsRemoteCopy: vi.fn(() => Promise.resolve(false)),
}));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  failure: vi.fn(),
  info: vi.fn(),
  loading: vi.fn(() => "toast-id"),
  progress: vi.fn(() => "toast-id"),
  dismiss: vi.fn(),
}));
vi.mock("@/components/ui/Toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/Toast")>()),
  toast: toastMock,
}));

const seedRowMock = vi.hoisted(() => vi.fn());
vi.mock("./transferFeedback", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./transferFeedback")>()),
  seedTransferQueueRow: seedRowMock,
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: vi.fn(() => Promise.resolve(null)),
  open: vi.fn(() => Promise.resolve(null)),
}));

import { useAppStore } from "@/store/appStore";
import { currentFileBrowsersView } from "@/store/fileBrowsersBridge";
import { seedFileBrowsers, setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";

setupFileBrowsersRegion();

// Test the navigateUp path-logic through the shared helpers it delegates to
// (#4372), rather than through the hook, to avoid complex React rendering for
// essentially pure functions.
function navigateUpLogic(currentPath: string): string | null {
  const parentPath = parentDir(currentPath);
  return parentPath === normalizeDirPath(currentPath) ? null : parentPath;
}

describe("useLocalFileSystem — navigateUp path logic", () => {
  describe("Unix paths", () => {
    it("navigates up from a nested path", () => {
      expect(navigateUpLogic("/home/user/documents")).toBe("/home/user");
    });

    it("navigates up from a single-depth path", () => {
      expect(navigateUpLogic("/home")).toBe("/");
    });

    it("returns null (no-op) from root /", () => {
      expect(navigateUpLogic("/")).toBeNull();
    });

    it("handles trailing slash", () => {
      expect(navigateUpLogic("/home/user/")).toBe("/home");
    });

    it("navigates up from deeply nested path", () => {
      expect(navigateUpLogic("/a/b/c/d/e")).toBe("/a/b/c/d");
    });
  });

  describe("Windows paths", () => {
    it("returns null from drive root C:/", () => {
      expect(navigateUpLogic("C:/")).toBeNull();
    });

    it("returns null from bare drive letter C:", () => {
      expect(navigateUpLogic("C:")).toBeNull();
    });

    it("navigates up from Windows nested path", () => {
      expect(navigateUpLogic("C:/Users/user")).toBe("C:/Users");
    });

    it("converts bare drive letter parent back to drive root C:/", () => {
      // e.g. navigating up from "C:/Users" should yield "C:/"
      expect(navigateUpLogic("C:/Users")).toBe("C:/");
    });
  });
});

describe("useLocalFileSystem — createDirectory path construction", () => {
  // Test the path construction logic inline to avoid complex hook rendering.
  function buildNewDirPath(currentPath: string, name: string): string {
    return joinPath(currentPath, name);
  }

  it("constructs path correctly from /home/user", () => {
    expect(buildNewDirPath("/home/user", "projects")).toBe("/home/user/projects");
  });

  it("constructs path from root /", () => {
    expect(buildNewDirPath("/", "newdir")).toBe("/newdir");
  });

  it("handles trailing slash in currentPath", () => {
    expect(buildNewDirPath("/home/user/", "docs")).toBe("/home/user/docs");
  });
});

describe("useLocalFileSystem — renameEntry path construction", () => {
  function buildRenamePath(oldPath: string, newName: string): string {
    const parentDir = oldPath.split("/").slice(0, -1).join("/") || "/";
    return parentDir === "/" ? `/${newName}` : `${parentDir}/${newName}`;
  }

  it("renames file in nested directory", () => {
    expect(buildRenamePath("/home/user/old.txt", "new.txt")).toBe("/home/user/new.txt");
  });

  it("renames file in root directory", () => {
    expect(buildRenamePath("/old.txt", "new.txt")).toBe("/new.txt");
  });

  it("renames file in deeply nested directory", () => {
    expect(buildRenamePath("/a/b/c/old.txt", "new.txt")).toBe("/a/b/c/new.txt");
  });
});

describe("useLocalFileSystem — store integration", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("the local pane path defaults to a string", () => {
    // The region initializes the local pane path, just verify it's a string
    expect(typeof currentFileBrowsersView().local.path).toBe("string");
  });

  it("navigateLocal commits the path to the region", async () => {
    // navigateLocal is async: it calls localListDir then reports the path
    await useAppStore.getState().navigateLocal("/test/path");
    await Promise.resolve();
    expect(currentFileBrowsersView().local.path).toBe("/test/path");
  });
});

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { localCopyStart } from "@/services/api";
import { useLocalFileSystem } from "./useLocalFileSystem";
import type { UploadTargetOptions } from "@/utils/fileDragMove";

describe("useLocalFileSystem — uploadFileFromPath API call", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("calls localCopyStart with the correct destination path", async () => {
    seedFileBrowsers({
      local: { path: "/destination/dir", entries: [], loading: false, error: null },
    });

    let uploadFn: ((path: string) => Promise<void>) | undefined;
    function Harness() {
      const { uploadFileFromPath } = useLocalFileSystem();
      uploadFn = uploadFileFromPath;
      return null;
    }

    await act(async () => {
      root.render(React.createElement(Harness));
    });

    await act(async () => {
      await uploadFn!("/source/photo.jpg");
    });

    expect(vi.mocked(localCopyStart)).toHaveBeenCalledWith(
      "/source/photo.jpg",
      "/destination/dir/photo.jpg",
      false,
      expect.any(Function),
      expect.any(Function)
    );
  });

  it("skips copy when source and destination are the same path", async () => {
    seedFileBrowsers({ local: { path: "/source", entries: [], loading: false, error: null } });

    let uploadFn: ((path: string) => Promise<void>) | undefined;
    function Harness() {
      const { uploadFileFromPath } = useLocalFileSystem();
      uploadFn = uploadFileFromPath;
      return null;
    }

    await act(async () => {
      root.render(React.createElement(Harness));
    });

    await act(async () => {
      await uploadFn!("/source/photo.jpg");
    });

    expect(vi.mocked(localCopyStart)).not.toHaveBeenCalled();
  });

  it("handles Windows-style backslash source path", async () => {
    seedFileBrowsers({ local: { path: "/uploads", entries: [], loading: false, error: null } });

    let uploadFn: ((path: string) => Promise<void>) | undefined;
    function Harness() {
      const { uploadFileFromPath } = useLocalFileSystem();
      uploadFn = uploadFileFromPath;
      return null;
    }

    await act(async () => {
      root.render(React.createElement(Harness));
    });

    await act(async () => {
      await uploadFn!("C:\\Users\\Alice\\report.docx");
    });

    expect(vi.mocked(localCopyStart)).toHaveBeenCalledWith(
      "C:\\Users\\Alice\\report.docx",
      "/uploads/report.docx",
      false,
      expect.any(Function),
      expect.any(Function)
    );
  });

  // A drop onto the local pane writes over a file only after a confirmed
  // Replace (#7743).
  it("passes a confirmed Replace through to localCopyStart", async () => {
    seedFileBrowsers({ local: { path: "/uploads", entries: [], loading: false, error: null } });

    let uploadFn: ((path: string, options?: UploadTargetOptions) => Promise<void>) | undefined;
    function Harness() {
      const { uploadFileFromPath } = useLocalFileSystem();
      uploadFn = uploadFileFromPath;
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    await act(async () => {
      await uploadFn!("/source/photo.jpg", { overwrite: true });
    });

    expect(vi.mocked(localCopyStart).mock.calls[0][2]).toBe(true);
  });

  it("hands a no-clobber refusal back to the caller (#7743)", async () => {
    seedFileBrowsers({ local: { path: "/uploads", entries: [], loading: false, error: null } });
    vi.mocked(localCopyStart).mockRejectedValueOnce(
      new Error("/uploads/photo.jpg: already exists; it was not replaced")
    );

    let uploadFn: ((path: string) => Promise<void>) | undefined;
    function Harness() {
      const { uploadFileFromPath } = useLocalFileSystem();
      uploadFn = uploadFileFromPath;
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    let refusal: unknown = null;
    await act(async () => {
      await uploadFn!("/source/photo.jpg").catch((err: unknown) => {
        refusal = err;
      });
    });

    expect(String(refusal)).toMatch(/already exists/);
  });
});

// ── Full hook-surface coverage: each action wires the right api call ───────────
// These render the real hook (not the extracted pure helpers above) so the
// useCallback closures and their store/api plumbing are exercised end-to-end.
import type { FileEntry } from "@/types/connection";
import {
  folderPasteBegin,
  folderPasteEnd,
  folderPasteLinkTransfer,
  localMkdir,
  localWriteFile,
  localDelete,
  localListDir,
  localRename,
  localSetPermissions,
  sessionDeleteFile,
  sessionDownload,
  sessionListFiles,
  sessionDownloadToLocalFile,
  sessionSupportsTransferQueue,
  vscodeOpenLocal,
} from "@/services/api";
import { joinPath, normalizeDirPath, parentDir } from "@/utils/paths";
import { flushAsync } from "@/test/flushAsync";

describe("useLocalFileSystem — action wiring", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  type LocalFs = ReturnType<typeof useLocalFileSystem>;

  async function mountHook(path = "/home/user", entries: FileEntry[] = []): Promise<LocalFs> {
    seedFileBrowsers({ local: { path, entries, loading: false, error: null } });
    let api: LocalFs | undefined;
    function Harness() {
      api = useLocalFileSystem();
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    return api!;
  }

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("exposes stable static props (always connected, permissions supported)", async () => {
    const api = await mountHook();
    expect(api.isConnected).toBe(true);
    expect(api.supportsPermissions).toBe(true);
    // uploadFile is a no-op on the local pane (files are already local).
    await expect(api.uploadFile()).resolves.toBeUndefined();
  });

  it("createDirectory calls localMkdir with the joined path", async () => {
    const api = await mountHook("/home/user");
    await act(async () => {
      await api.createDirectory("projects");
    });
    expect(vi.mocked(localMkdir)).toHaveBeenCalledWith("/home/user/projects");
  });

  it("createDirectory joins correctly at root", async () => {
    const api = await mountHook("/");
    await act(async () => {
      await api.createDirectory("newdir");
    });
    expect(vi.mocked(localMkdir)).toHaveBeenCalledWith("/newdir");
  });

  it("createFile writes an empty file at the joined path", async () => {
    const api = await mountHook("/home/user");
    await act(async () => {
      await api.createFile("notes.txt");
    });
    // An exclusive create, so it can never truncate an existing file (#5157).
    expect(vi.mocked(localWriteFile)).toHaveBeenCalledWith("/home/user/notes.txt", "", {
      exclusive: true,
    });
  });

  it("createFile overwrites only once the replacement is confirmed (#5157)", async () => {
    const api = await mountHook("/home/user");
    await act(async () => {
      await api.createFile("notes.txt", { overwrite: true });
    });
    expect(vi.mocked(localWriteFile)).toHaveBeenCalledWith("/home/user/notes.txt", "", {
      exclusive: false,
    });
  });

  it("deleteEntry forwards the path and isDirectory flag", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.deleteEntry("/home/user/old", true);
    });
    expect(vi.mocked(localDelete)).toHaveBeenCalledWith("/home/user/old", true);
  });

  it("renameEntry rebuilds the sibling path from the parent directory", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.renameEntry("/home/user/old.txt", "new.txt");
    });
    // A no-replace rename unless the user confirmed replacing (#5157).
    expect(vi.mocked(localRename)).toHaveBeenCalledWith(
      "/home/user/old.txt",
      "/home/user/new.txt",
      { overwrite: false }
    );
  });

  it("renameEntry replaces the target once confirmed (#5157)", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.renameEntry("/home/user/old.txt", "new.txt", { overwrite: true });
    });
    expect(vi.mocked(localRename)).toHaveBeenCalledWith(
      "/home/user/old.txt",
      "/home/user/new.txt",
      { overwrite: true }
    );
  });

  it("renameEntry renames a raw-addressed entry into its shown folder (#7824)", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.renameEntry("/home/user/caf\uFFFD.txt", "cafe.txt", { source: "\u0000raw:abc" });
    });
    expect(vi.mocked(localRename)).toHaveBeenCalledWith("\u0000raw:abc", "/home/user/cafe.txt", {
      overwrite: false,
    });
  });

  it("setPermissions forwards path and mode", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.setPermissions("/home/user/script.sh", 0o755);
    });
    expect(vi.mocked(localSetPermissions)).toHaveBeenCalledWith("/home/user/script.sh", 0o755);
  });

  it("openInVscode opens the local path", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.openInVscode("/home/user/file.ts");
    });
    expect(vi.mocked(vscodeOpenLocal)).toHaveBeenCalledWith("/home/user/file.ts");
  });

  it("downloadEntryTo words its feedback as a saved copy (#8945)", async () => {
    const api = await mountHook();
    const sub: FileEntry = {
      name: "sub",
      path: "/home/user/sub",
      isDirectory: true,
      size: 0,
      modified: "",
      permissions: null,
      writable: null,
    };
    await act(async () => {
      await api.downloadEntryTo(sub, "/dest");
    });
    expect(vi.mocked(localCopyStart)).toHaveBeenCalledWith(
      "/home/user/sub",
      "/dest/sub",
      false,
      expect.any(Function),
      expect.any(Function)
    );
    expect(toastMock.progress).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Saving a copy of sub…" })
    );
    expect(toastMock.success).toHaveBeenCalledWith("Saved a copy of sub", { id: "toast-id" });
  });

  it("copyEntry stores a local copy clipboard", async () => {
    const api = await mountHook("/home/user");
    act(() => {
      api.copyEntry([
        {
          name: "a.txt",
          path: "/home/user/a.txt",
          isDirectory: false,
          size: 1,
          modified: "",
          permissions: null,
          writable: null,
        },
      ]);
    });
    const clip = currentFileBrowsersView().clipboard;
    expect(clip?.operation).toBe("copy");
    expect(clip?.sourceMode).toBe("local");
    expect(clip?.sourcePath).toBe("/home/user");
  });

  it("cutEntry stores a local cut clipboard", async () => {
    const api = await mountHook("/home/user");
    act(() => {
      api.cutEntry([
        {
          name: "a.txt",
          path: "/home/user/a.txt",
          isDirectory: false,
          size: 1,
          modified: "",
          permissions: null,
          writable: null,
        },
      ]);
    });
    const clip = currentFileBrowsersView().clipboard;
    expect(clip?.operation).toBe("cut");
    expect(clip?.sourceMode).toBe("local");
  });

  it("pasteEntry copies a local→local clipboard via localCopyStart", async () => {
    const api = await mountHook("/dest");
    act(() => {
      useAppStore.getState().setFileClipboard({
        entries: [
          {
            name: "a.txt",
            path: "/src/a.txt",
            isDirectory: false,
            size: 1,
            modified: "",
            permissions: null,
            writable: null,
          },
        ],
        operation: "copy",
        sourceMode: "local",
        sourcePath: "/src",
      });
    });
    await act(async () => {
      await api.pasteEntry();
    });
    expect(vi.mocked(localCopyStart)).toHaveBeenCalledWith(
      "/src/a.txt",
      "/dest/a.txt",
      false,
      expect.any(Function),
      expect.any(Function)
    );
  });

  it("pasteEntry copies a name that is not valid UTF-8 under its own bytes (#7842)", async () => {
    // `/src/caf\xE9.txt`, as the listing addresses it.
    const address = "\u0000raw:L3NyYy9jYWbpLnR4dA";
    const api = await mountHook("/dest");
    act(() => {
      useAppStore.getState().setFileClipboard({
        entries: [
          {
            name: "caf\uFFFD.txt",
            path: address,
            isDirectory: false,
            size: 1,
            modified: "",
            permissions: null,
            writable: null,
            undecodableName: true,
            rawPath: "L3NyYy9jYWbpLnR4dA",
          },
        ],
        operation: "copy",
        sourceMode: "local",
        sourcePath: "/src",
      });
    });
    await act(async () => {
      await api.pasteEntry();
    });
    // `/dest/caf\xE9.txt`: never `/dest/caf\uFFFD.txt`, its lossy twin.
    expect(vi.mocked(localCopyStart)).toHaveBeenCalledWith(
      address,
      "\u0000raw:L2Rlc3QvY2Fm6S50eHQ",
      false,
      expect.any(Function),
      expect.any(Function)
    );
  });

  it("pasteEntry passes a confirmed Replace through to localCopyStart (#7743)", async () => {
    const api = await mountHook("/dest");
    act(() => {
      useAppStore.getState().setFileClipboard({
        entries: [
          {
            name: "a.txt",
            path: "/src/a.txt",
            isDirectory: false,
            size: 1,
            modified: "",
            permissions: null,
            writable: null,
          },
        ],
        operation: "copy",
        sourceMode: "local",
        sourcePath: "/src",
      });
    });
    await act(async () => {
      await api.pasteEntry({ overwrite: true });
    });
    expect(vi.mocked(localCopyStart).mock.calls[0].slice(0, 3)).toEqual([
      "/src/a.txt",
      "/dest/a.txt",
      true,
    ]);
  });

  it("pasteEntry moves a local→local cut clipboard via localRename and clears it", async () => {
    const api = await mountHook("/dest");
    act(() => {
      useAppStore.getState().setFileClipboard({
        entries: [
          {
            name: "a.txt",
            path: "/src/a.txt",
            isDirectory: false,
            size: 1,
            modified: "",
            permissions: null,
            writable: null,
          },
        ],
        operation: "cut",
        sourceMode: "local",
        sourcePath: "/src",
      });
    });
    await act(async () => {
      await api.pasteEntry();
    });
    expect(vi.mocked(localRename)).toHaveBeenCalledWith("/src/a.txt", "/dest/a.txt");
    expect(currentFileBrowsersView().clipboard).toBeNull();
  });

  // #9600: a move on this disk offers Undo, which renames the item back.
  it("pasteEntry of a local move offers Undo that moves the items back", async () => {
    const api = await mountHook("/dest");
    const entry = (name: string): FileEntry => ({
      name,
      path: `/src/${name}`,
      isDirectory: false,
      size: 1,
      modified: "",
      permissions: null,
      writable: null,
    });
    await act(async () => {
      await api.pasteEntry({
        clipboard: {
          entries: [entry("a.txt"), entry("b.txt")],
          operation: "cut",
          sourceMode: "local",
          sourcePath: "/src",
        },
        destDir: "/dest",
        verb: "Move",
      });
    });
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.info).toHaveBeenCalledTimes(1);
    const [message, options] = toastMock.info.mock.calls[0] as unknown as [
      string,
      { id?: string; testId?: string; action: { label: string; onClick: () => void } },
    ];
    expect(message).toBe("Moved 2 items to /dest");
    expect(options.id).toBe("toast-id");
    expect(options.testId).toBe("file-move-undo");
    expect(options.action.label).toBe("Undo");

    vi.mocked(localListDir).mockImplementation((dir: string) =>
      Promise.resolve(
        dir === "/dest"
          ? [
              { ...entry("a.txt"), path: "/dest/a.txt" },
              { ...entry("b.txt"), path: "/dest/b.txt" },
            ]
          : []
      )
    );
    vi.mocked(localRename).mockClear();
    await act(async () => {
      options.action.onClick();
      await flushAsync();
    });
    expect(vi.mocked(localRename)).toHaveBeenCalledWith("/dest/a.txt", "/src/a.txt", {
      overwrite: false,
    });
    expect(vi.mocked(localRename)).toHaveBeenCalledWith("/dest/b.txt", "/src/b.txt", {
      overwrite: false,
    });
    vi.mocked(localListDir).mockImplementation(() => Promise.resolve([]));
  });

  it("pasteEntry of a confirmed Replace offers no Undo", async () => {
    const api = await mountHook("/dest");
    await act(async () => {
      await api.pasteEntry({
        clipboard: {
          entries: [
            {
              name: "a.txt",
              path: "/src/a.txt",
              isDirectory: false,
              size: 1,
              modified: "",
              permissions: null,
              writable: null,
            },
          ],
          operation: "cut",
          sourceMode: "local",
          sourcePath: "/src",
        },
        destDir: "/dest",
        verb: "Move",
        overwrite: true,
      });
    });
    expect(toastMock.info).not.toHaveBeenCalled();
    expect(toastMock.success).toHaveBeenCalledWith("Moved “a.txt” to /dest", { id: "toast-id" });
  });

  it("pasteEntry with an explicit clipboard + destDir moves there and keeps the user clipboard", async () => {
    const api = await mountHook("/home/user");
    const userClip = {
      entries: [
        {
          name: "keep.txt",
          path: "/else/keep.txt",
          isDirectory: false,
          size: 1,
          modified: "",
          permissions: null,
          writable: null,
        },
      ],
      operation: "cut" as const,
      sourceMode: "local" as const,
      sourcePath: "/else",
    };
    act(() => {
      useAppStore.getState().setFileClipboard(userClip);
    });
    await act(async () => {
      await api.pasteEntry({
        clipboard: {
          entries: [
            {
              name: "dir",
              path: "/home/user/dir",
              isDirectory: true,
              size: 0,
              modified: "",
              permissions: null,
              writable: null,
            },
          ],
          operation: "cut",
          sourceMode: "local",
          sourcePath: "/home/user",
        },
        destDir: "/home/user/target/",
      });
    });
    expect(vi.mocked(localRename)).toHaveBeenCalledWith("/home/user/dir", "/home/user/target/dir");
    // The one-shot drag clipboard never clears the user's own cut clipboard.
    expect(currentFileBrowsersView().clipboard?.entries[0].name).toBe("keep.txt");
  });

  it("pasteEntry is a no-op with an empty clipboard", async () => {
    const api = await mountHook();
    act(() => {
      useAppStore.getState().setFileClipboard(null);
    });
    await act(async () => {
      await api.pasteEntry();
    });
    expect(vi.mocked(localCopyStart)).not.toHaveBeenCalled();
    expect(vi.mocked(localRename)).not.toHaveBeenCalled();
  });

  it("navigateTo commits the target path to the region", async () => {
    const api = await mountHook("/home/user");
    await act(async () => {
      api.navigateTo("/var/log");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(currentFileBrowsersView().local.path).toBe("/var/log");
  });

  it("navigateUp walks to the parent and commits it", async () => {
    const api = await mountHook("/home/user/docs");
    await act(async () => {
      api.navigateUp();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(currentFileBrowsersView().local.path).toBe("/home/user");
  });

  it("navigateUp is a no-op at root /", async () => {
    const api = await mountHook("/");
    await act(async () => {
      api.navigateUp();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(currentFileBrowsersView().local.path).toBe("/");
  });

  describe("failure feedback (#3458)", () => {
    const fileEntry = (name: string, dir: string): FileEntry => ({
      name,
      path: `${dir}/${name}`,
      isDirectory: false,
      size: 1,
      modified: "",
      permissions: null,
      writable: null,
    });

    it("pasteEntry reports a failed cut, keeps the clipboard and resolves", async () => {
      vi.mocked(localRename).mockRejectedValueOnce("Permission denied");
      const api = await mountHook("/dest");
      act(() => {
        useAppStore.getState().setFileClipboard({
          entries: [fileEntry("a.txt", "/src"), fileEntry("b.txt", "/src")],
          operation: "cut",
          sourceMode: "local",
          sourcePath: "/src",
        });
      });
      await act(async () => {
        await expect(api.pasteEntry()).resolves.toBeUndefined();
      });
      // The first failure stops the paste.
      expect(vi.mocked(localRename)).toHaveBeenCalledTimes(1);
      expect(toastMock.failure).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Couldn't paste 2 items",
          reason: "Permission denied",
          id: "toast-id",
        })
      );
      expect(toastMock.success).not.toHaveBeenCalled();
      expect(currentFileBrowsersView().clipboard?.entries).toHaveLength(2);
    });

    it("pasteEntry shows one summary success toast", async () => {
      const api = await mountHook("/dest");
      act(() => {
        useAppStore.getState().setFileClipboard({
          entries: [fileEntry("a.txt", "/src"), fileEntry("b.txt", "/src")],
          operation: "copy",
          sourceMode: "local",
          sourcePath: "/src",
        });
      });
      await act(async () => {
        await api.pasteEntry();
      });
      expect(vi.mocked(localCopyStart)).toHaveBeenCalledTimes(2);
      expect(toastMock.success).toHaveBeenCalledTimes(1);
      expect(toastMock.success).toHaveBeenCalledWith("Pasted 2 items", { id: "toast-id" });
    });

    it("pasteEntry names a raw destination folder by its text (#7867)", async () => {
      const api = await mountHook("/dest");
      await act(async () => {
        await api.pasteEntry({
          clipboard: {
            entries: [fileEntry("a.txt", "/src")],
            operation: "cut",
            sourceMode: "local",
            sourcePath: "/src",
          },
          destDir: RAW_DIR,
        });
      });
      expect(vi.mocked(localRename)).toHaveBeenCalledWith(
        "/src/a.txt",
        rawPathOf("/tmp/caf", 0xff, "/bad", 0xfe, "/a.txt")
      );
      expect(toastMock.success).toHaveBeenCalledWith(`Pasted “a.txt” to ${RAW_DIR_SHOWN}`, {
        id: "toast-id",
      });
    });

    it("pasteEntry of a queued (large) copy seeds a local queue row and defers the toast", async () => {
      vi.mocked(localCopyStart).mockImplementationOnce(
        async (src, _dest, _overwrite, onRegistered) => {
          onRegistered?.("xfer-1", src);
          return true;
        }
      );
      const api = await mountHook("/dest");
      act(() => {
        useAppStore.getState().setFileClipboard({
          entries: [fileEntry("big.iso", "/src")],
          operation: "copy",
          sourceMode: "local",
          sourcePath: "/src",
        });
      });
      await act(async () => {
        await api.pasteEntry();
      });
      expect(seedRowMock).toHaveBeenCalledWith({
        transferId: "xfer-1",
        sessionId: "local",
        direction: "download",
        remotePath: "/src/big.iso",
      });
      // The transfer-progress event path owns the terminal toast of a tracked copy.
      expect(toastMock.success).not.toHaveBeenCalled();
      expect(toastMock.dismiss).toHaveBeenCalledWith("toast-id");
    });

    // A folder queues each of its large files as its own row (#3605).
    it("pasteEntry of a folder seeds one row per queued file, named after that file", async () => {
      vi.mocked(localCopyStart).mockImplementationOnce(
        async (_src, _dest, _overwrite, onRegistered) => {
          onRegistered?.("xfer-a", "/src/photos/a.raw");
          onRegistered?.("xfer-b", "/src/photos/2024/b.raw");
          return true;
        }
      );
      const api = await mountHook("/dest");
      act(() => {
        useAppStore.getState().setFileClipboard({
          entries: [{ ...fileEntry("photos", "/src"), isDirectory: true }],
          operation: "copy",
          sourceMode: "local",
          sourcePath: "/src",
        });
      });
      await act(async () => {
        await api.pasteEntry();
      });
      expect(vi.mocked(localCopyStart)).toHaveBeenCalledWith(
        "/src/photos",
        "/dest/photos",
        false,
        expect.any(Function),
        expect.any(Function)
      );
      expect(seedRowMock.mock.calls).toEqual([
        [
          {
            transferId: "xfer-a",
            sessionId: "local",
            direction: "download",
            remotePath: "/src/photos/a.raw",
          },
        ],
        [
          {
            transferId: "xfer-b",
            sessionId: "local",
            direction: "download",
            remotePath: "/src/photos/2024/b.raw",
          },
        ],
      ]);
    });

    it("pasteEntry of a folder reports the special files it skipped", async () => {
      vi.mocked(localCopyStart).mockImplementationOnce(
        async (_src, _dest, _overwrite, _onRegistered, onSkipped) => {
          onSkipped?.(["run/a.sock", "run/b.sock", "fifo", "dev/null0"]);
          return false;
        }
      );
      const api = await mountHook("/dest");
      act(() => {
        useAppStore.getState().setFileClipboard({
          entries: [{ ...fileEntry("tree", "/src"), isDirectory: true }],
          operation: "copy",
          sourceMode: "local",
          sourcePath: "/src",
        });
      });
      await act(async () => {
        await api.pasteEntry();
      });
      expect(toastMock.info).toHaveBeenCalledWith(
        "Skipped 4 special files (sockets, pipes or devices): run/a.sock, run/b.sock, fifo and 1 more"
      );
      expect(toastMock.success).toHaveBeenCalledWith("Pasted “tree”", { id: "toast-id" });
    });

    it("uploadFileFromPath (OS drop) reports a failed copy instead of rejecting", async () => {
      vi.mocked(localCopyStart).mockRejectedValueOnce("Disk full");
      const api = await mountHook("/dest");
      await act(async () => {
        await expect(api.uploadFileFromPath("/elsewhere/big.iso")).resolves.toBeUndefined();
      });
      expect(toastMock.failure).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Couldn't copy \u201cbig.iso\u201d",
          reason: "Disk full",
          id: "toast-id",
        })
      );
    });

    it("the failed copy's Retry copies the same file again (#7098)", async () => {
      vi.mocked(localCopyStart).mockRejectedValueOnce("Disk full");
      const api = await mountHook("/dest");
      await act(async () => {
        await api.uploadFileFromPath("/elsewhere/big.iso");
      });
      const { retry } = toastMock.failure.mock.calls[0][0] as { retry?: () => void };
      expect(retry).toBeTypeOf("function");
      await act(async () => {
        retry?.();
      });
      await vi.waitFor(() => expect(vi.mocked(localCopyStart)).toHaveBeenCalledTimes(2));
      expect(vi.mocked(localCopyStart).mock.calls[1].slice(0, 2)).toEqual([
        "/elsewhere/big.iso",
        "/dest/big.iso",
      ]);
    });
  });
  describe("session → local paste (#3563)", () => {
    const remoteFile = (name: string, dir = "/srv"): FileEntry => ({
      name,
      path: `${dir}/${name}`,
      isDirectory: false,
      size: 1,
      modified: "",
      permissions: null,
      writable: null,
    });

    function setRemoteClipboard(entries: FileEntry[], operation: "copy" | "cut" = "copy") {
      act(() => {
        useAppStore.getState().setFileClipboard({
          entries,
          operation,
          sourceMode: "session",
          sourcePath: "/srv",
          terminalSessionId: "ssh-1",
        });
      });
    }

    it("downloads a remote file over the transfer queue and seeds its row", async () => {
      vi.mocked(sessionDownload).mockImplementationOnce(async (_s, _r, _l, _o, onRegistered) => {
        onRegistered?.("xfer-d");
        return 1;
      });
      const api = await mountHook("/home/user");
      setRemoteClipboard([remoteFile("a.log")]);
      await act(async () => {
        await api.pasteEntry();
      });
      expect(vi.mocked(sessionSupportsTransferQueue)).toHaveBeenCalledWith("ssh-1");
      expect(vi.mocked(sessionDownload)).toHaveBeenCalledWith(
        "ssh-1",
        "/srv/a.log",
        "/home/user/a.log",
        false,
        expect.any(Function)
      );
      expect(seedRowMock).toHaveBeenCalledWith({
        transferId: "xfer-d",
        sessionId: "ssh-1",
        direction: "download",
        remotePath: "/srv/a.log",
        localPath: "/home/user/a.log",
      });
      // The queued leg's event path owns the success toast; the pending one is dismissed.
      expect(toastMock.progress).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Pasting “a.log”…" })
      );
      expect(toastMock.dismiss).toHaveBeenCalledWith("toast-id");
      expect(toastMock.failure).not.toHaveBeenCalled();
      // A copy keeps the clipboard.
      expect(currentFileBrowsersView().clipboard?.entries[0].name).toBe("a.log");
    });

    it("falls back to a backend byte copy for a session without a transfer queue", async () => {
      vi.mocked(sessionSupportsTransferQueue).mockResolvedValueOnce(false);
      const api = await mountHook("/home/user");
      setRemoteClipboard([remoteFile("b.txt")]);
      await act(async () => {
        await api.pasteEntry();
      });
      expect(vi.mocked(sessionDownload)).not.toHaveBeenCalled();
      expect(vi.mocked(sessionDownloadToLocalFile)).toHaveBeenCalledWith(
        "ssh-1",
        "/srv/b.txt",
        "/home/user/b.txt",
        false
      );
      expect(toastMock.success).toHaveBeenCalledWith("Pasted “b.txt”", { id: "toast-id" });
    });

    it("recreates a remote folder locally and copies its tree", async () => {
      vi.mocked(sessionListFiles).mockResolvedValueOnce([remoteFile("x", "/srv/proj")]);
      const api = await mountHook("/home/user");
      setRemoteClipboard([{ ...remoteFile("proj"), isDirectory: true }]);
      await act(async () => {
        await api.pasteEntry();
      });
      expect(vi.mocked(localMkdir)).toHaveBeenCalledWith("/home/user/proj");
      // The folder walk lists page by page (#7807), so the call carries its page callback.
      expect(vi.mocked(sessionListFiles)).toHaveBeenCalledWith(
        "ssh-1",
        "/srv/proj",
        expect.any(Function)
      );
      expect(vi.mocked(sessionDownload).mock.calls.map((c) => c[2])).toEqual(["/home/user/proj/x"]);
    });

    it("a cut removes the remote source once copied and clears the clipboard", async () => {
      const api = await mountHook("/home/user");
      setRemoteClipboard([remoteFile("a.log"), remoteFile("b.log")], "cut");
      await act(async () => {
        await api.pasteEntry();
      });
      expect(vi.mocked(sessionDeleteFile).mock.calls).toEqual([
        ["ssh-1", "/srv/a.log"],
        ["ssh-1", "/srv/b.log"],
      ]);
      expect(currentFileBrowsersView().clipboard).toBeNull();
    });

    it("a failed download reports the error, keeps the source and the cut clipboard", async () => {
      vi.mocked(sessionDownload).mockRejectedValueOnce(new Error("Permission denied"));
      const api = await mountHook("/home/user");
      setRemoteClipboard([remoteFile("a.log"), remoteFile("b.log")], "cut");
      await act(async () => {
        await expect(api.pasteEntry()).resolves.toBeUndefined();
      });
      expect(toastMock.failure).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Couldn't paste 2 items",
          reason: expect.objectContaining({ message: "Permission denied" }),
          id: "toast-id",
        })
      );
      expect(vi.mocked(sessionDownload)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(sessionDeleteFile)).not.toHaveBeenCalled();
      expect(currentFileBrowsersView().clipboard?.entries).toHaveLength(2);
    });

    describe("interrupted-paste manifest (#3912)", () => {
      const remoteFolder = { ...remoteFile("proj"), isDirectory: true };

      it("records a remote folder paste until its last file landed", async () => {
        vi.mocked(sessionListFiles).mockResolvedValueOnce([remoteFile("x", "/srv/proj")]);
        vi.mocked(sessionDownload).mockImplementationOnce(async (_s, _r, _l, _o, onRegistered) => {
          onRegistered?.("xfer-x");
          return 1;
        });
        const api = await mountHook("/home/user");
        setRemoteClipboard([remoteFolder]);
        await act(async () => {
          await api.pasteEntry();
        });
        expect(vi.mocked(folderPasteBegin)).toHaveBeenCalledWith(
          "copy",
          { sessionId: "ssh-1", connectionId: null, label: null, path: "/srv/proj" },
          { sessionId: null, connectionId: null, label: "Local", path: "/home/user/proj" }
        );
        // The in-flight download is reported through the paste after a restart (#3643).
        expect(vi.mocked(folderPasteLinkTransfer)).toHaveBeenCalledWith("paste-1", "xfer-x");
        expect(vi.mocked(folderPasteEnd)).toHaveBeenCalledWith("paste-1");
        const begin = vi.mocked(folderPasteBegin).mock.invocationCallOrder[0];
        const download = vi.mocked(sessionDownload).mock.invocationCallOrder[0];
        const end = vi.mocked(folderPasteEnd).mock.invocationCallOrder[0];
        expect(begin).toBeLessThan(download);
        expect(download).toBeLessThan(end);
      });

      it("keeps the manifest when a file of the folder fails", async () => {
        vi.mocked(sessionListFiles).mockResolvedValueOnce([remoteFile("x", "/srv/proj")]);
        vi.mocked(sessionDownload).mockRejectedValueOnce(new Error("Connection lost"));
        const api = await mountHook("/home/user");
        setRemoteClipboard([remoteFolder]);
        await act(async () => {
          await api.pasteEntry();
        });
        expect(vi.mocked(folderPasteBegin)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(folderPasteEnd)).not.toHaveBeenCalled();
      });

      it("removes a moved folder's remote source before ending the manifest", async () => {
        const api = await mountHook("/home/user");
        setRemoteClipboard([remoteFolder], "cut");
        await act(async () => {
          await api.pasteEntry();
        });
        expect(vi.mocked(folderPasteBegin)).toHaveBeenCalledWith(
          "cut",
          expect.objectContaining({ sessionId: "ssh-1", path: "/srv/proj" }),
          expect.objectContaining({ sessionId: null, path: "/home/user/proj" })
        );
        expect(vi.mocked(sessionDeleteFile)).toHaveBeenCalledWith("ssh-1", "/srv/proj");
        const del = vi.mocked(sessionDeleteFile).mock.invocationCallOrder[0];
        const end = vi.mocked(folderPasteEnd).mock.invocationCallOrder[0];
        expect(del).toBeLessThan(end);
      });

      it("never records a single-file paste (its transfer row resumes on its own)", async () => {
        const api = await mountHook("/home/user");
        setRemoteClipboard([remoteFile("a.log")]);
        await act(async () => {
          await api.pasteEntry();
        });
        expect(vi.mocked(folderPasteBegin)).not.toHaveBeenCalled();
      });
    });

    it("reports a remote clipboard whose session is gone instead of doing nothing", async () => {
      const api = await mountHook("/home/user");
      act(() => {
        useAppStore.getState().setFileClipboard({
          entries: [remoteFile("a.log")],
          operation: "copy",
          sourceMode: "session",
          sourcePath: "/srv",
          terminalSessionId: null,
        });
      });
      await act(async () => {
        await api.pasteEntry();
      });
      expect(toastMock.error).toHaveBeenCalledWith(
        "Cannot paste: the remote session these items came from is no longer connected"
      );
      expect(vi.mocked(sessionDownload)).not.toHaveBeenCalled();
    });
  });
});

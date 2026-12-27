import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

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

const { listFilesMock } = vi.hoisted(() => ({
  listFilesMock: vi.fn((_sessionId: string, _path: string) => Promise.resolve([] as FileEntry[])),
}));

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(() => Promise.resolve([])),
  localMkdir: vi.fn(() => Promise.resolve()),
  // Default: a dropped path is a plain file. The folder-drop suite (#3966)
  // overrides this for a folder.
  localStat: vi.fn((path: string) =>
    Promise.resolve({
      name: path.split("/").pop() ?? path,
      path,
      isDirectory: false,
      size: 1,
      modified: "",
      permissions: null,
      writable: null,
    })
  ),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  sessionListFiles: listFilesMock,
  // The file browser lists a folder's first page (#7747); these tests drive
  // it through the whole-folder `sessionListFiles` mock, called at once so
  // queued `mockImplementationOnce` answers keep their order.
  sessionListFirstPage: vi.fn((sessionId: string, path: string) =>
    Promise.resolve(listFilesMock(sessionId, path)).then((entries) => ({
      entries,
      nextCursor: null,
    }))
  ),
  sessionListFilesPage: vi.fn(),
  sessionReadFile: vi.fn(() => Promise.resolve(new Uint8Array())),
  sessionWriteFile: vi.fn(() => Promise.resolve()),
  sessionUploadLocalFile: vi.fn(() => Promise.resolve()),
  sessionDownloadToLocalFile: vi.fn(() => Promise.resolve()),
  sessionDeleteFile: vi.fn(() => Promise.resolve()),
  sessionRenameFile: vi.fn(() => Promise.resolve()),
  sessionMkdir: vi.fn(() => Promise.resolve()),
  sessionCheckPaste: vi.fn(() => Promise.resolve()),
  sessionCopy: vi.fn(() => Promise.resolve()),
  // Default: the destination does not hold names as bytes (#7853, #7946).
  sessionKeepsRawNames: vi.fn(() => Promise.resolve(false)),
  sessionSetPermissions: vi.fn(() => Promise.resolve()),
  sessionCreateSymlink: vi.fn(() => Promise.resolve()),
  sessionDownload: vi.fn(() => Promise.resolve(0)),
  sessionUpload: vi.fn(() => Promise.resolve(0)),
  sessionCopyRemote: vi.fn(() => Promise.resolve(0)),
  sessionVscodeOpenRemote: vi.fn(() => Promise.resolve()),
  folderPasteBegin: vi.fn(() => Promise.resolve("paste-1")),
  folderPasteEnd: vi.fn(() => Promise.resolve()),
  folderPasteLinkTransfer: vi.fn(() => Promise.resolve()),
  localDelete: vi.fn(() => Promise.resolve()),
  // Default: reject → session is byte-based (Docker / FTP / agent). The
  // SFTP-backed suite overrides this to resolve.
  sessionHasExecCapability: vi.fn(() => Promise.reject(new Error("not sftp-backed"))),
  // Default: false → session is NOT queue-capable (Docker / agent), so transfers
  // use the byte-based fallback. The SFTP and FTP suites override this to true.
  sessionSupportsTransferQueue: vi.fn(() => Promise.resolve(false)),
  // Default: no chmod / chown / symlink (Docker / FTP / WSL). The attribute-op
  // suite overrides this per session type (#4353).
  sessionFileCapabilities: vi.fn(() =>
    Promise.resolve({ permissions: false, owner: false, symlink: false })
  ),
  // Default: false → the session cannot be an end of a streamed remote copy
  // (FTP / agent). SFTP-backed suites override this to true, and so does the
  // Docker case (#3586).
  sessionSupportsRemoteCopy: vi.fn(() => Promise.resolve(false)),
  // The real marker class so `error instanceof TransferTerminalError` in
  // runTransfer resolves correctly (#1286).
  TransferTerminalError: class TransferTerminalError extends Error {
    readonly phase: "cancelled" | "error";
    constructor(phase: "cancelled" | "error", message: string) {
      super(message);
      this.name = "TransferTerminalError";
      this.phase = phase;
    }
  },
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(() => Promise.resolve(null)),
  save: vi.fn(() => Promise.resolve("/local/save.txt")),
}));

vi.mock("@/components/ui", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    failure: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(),
    progress: vi.fn(),
    promise: vi.fn(),
    dismiss: vi.fn(),
  },
}));

// Byte-based local legs are copied by the backend (#3115); the hook must never
// reach for the fs plugin, so importing it fails the test.
vi.mock("@tauri-apps/plugin-fs", () => {
  throw new Error("useSessionFileSystem must not use the fs plugin (#3115)");
});

// The Transfer Queue seed goes through the transfers bridge (see
// transferFeedback.seedTransferQueueRow), so this is the seam that proves a
// session→session paste registers tracked rows in the region-fed queue (#2469).
vi.mock("@/store/transfersBridge", () => ({
  dispatchTransferIntentBestEffort: vi.fn(),
}));

// Local temp path used by an SFTP-backed session→session copy (download → temp
// → upload). Deterministic join so the temp path is assertable.
vi.mock("@tauri-apps/api/path", () => ({
  tempDir: vi.fn(() => Promise.resolve("/tmp")),
  join: vi.fn((...parts: string[]) => Promise.resolve(parts.join("/"))),
}));

// navigateUp logic extracted from useSessionFileSystem
function navigateUpSession(currentPath: string): string | null {
  if (currentPath === "/") return null; // no-op
  const parentPath = currentPath.split("/").slice(0, -1).join("/") || "/";
  return parentPath;
}

describe("useSessionFileSystem — navigateUp path logic", () => {
  it("navigates up from a nested path", () => {
    expect(navigateUpSession("/home/user/docs")).toBe("/home/user");
  });

  it("navigates up from single-depth path", () => {
    expect(navigateUpSession("/home")).toBe("/");
  });

  it("returns null (no-op) at root /", () => {
    expect(navigateUpSession("/")).toBeNull();
  });
});

// Path construction logic for createDirectory
function buildSessionDirPath(currentPath: string, name: string): string {
  return currentPath === "/" ? `/${name}` : `${currentPath}/${name}`;
}

// Path construction for renameEntry
function buildSessionRenamePath(oldPath: string, newName: string): string {
  const parentDir = oldPath.split("/").slice(0, -1).join("/") || "/";
  return parentDir === "/" ? `/${newName}` : `${parentDir}/${newName}`;
}

describe("useSessionFileSystem — path construction", () => {
  describe("createDirectory", () => {
    it("creates path from root", () => {
      expect(buildSessionDirPath("/", "newdir")).toBe("/newdir");
    });

    it("creates path from nested directory", () => {
      expect(buildSessionDirPath("/home/user", "projects")).toBe("/home/user/projects");
    });
  });

  describe("renameEntry", () => {
    it("renames in nested directory", () => {
      expect(buildSessionRenamePath("/home/user/old.txt", "new.txt")).toBe("/home/user/new.txt");
    });

    it("renames in root directory", () => {
      expect(buildSessionRenamePath("/old.txt", "new.txt")).toBe("/new.txt");
    });
  });
});

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import {
  sessionDownloadToLocalFile,
  sessionUploadLocalFile,
  sessionWriteFile,
} from "@/services/api";
import { useSessionFileSystem } from "./useSessionFileSystem";
import { downloadSessionEntryTo } from "./sessionFileDownload";

/** The remote file the download tests fetch into `/local`. */
const REMOTE_FILE: FileEntry = {
  name: "file.txt",
  path: "/remote/dir/file.txt",
  isDirectory: false,
  size: 12,
  modified: "",
  permissions: null,
  writable: null,
};
import { useAppStore } from "@/store/appStore";
import { currentFileBrowsersView } from "@/store/fileBrowsersBridge";
import { seedFileBrowsers, setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";

setupFileBrowsersRegion();

describe("useSessionFileSystem — uploadFileFromPath API call", () => {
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

  it("calls sessionUploadLocalFile with the correct remote path", async () => {
    useAppStore.setState({ sessionFileBrowserId: "sess-1" });
    seedFileBrowsers({
      session: { path: "/remote/dir", entries: [], loading: false, error: null },
    });

    let uploadFn: ((path: string) => Promise<void>) | undefined;
    function Harness() {
      const { uploadFileFromPath } = useSessionFileSystem();
      uploadFn = uploadFileFromPath;
      return null;
    }

    await act(async () => {
      root.render(React.createElement(Harness));
    });

    await act(async () => {
      await uploadFn!("/local/data.csv");
    });

    expect(vi.mocked(sessionUploadLocalFile)).toHaveBeenCalledWith(
      "sess-1",
      "/local/data.csv",
      "/remote/dir/data.csv",
      false
    );
  });

  it("calls sessionUploadLocalFile with root-level path when sessionCurrentPath is /", async () => {
    useAppStore.setState({ sessionFileBrowserId: "sess-1" });
    seedFileBrowsers({ session: { path: "/", entries: [], loading: false, error: null } });

    let uploadFn: ((path: string) => Promise<void>) | undefined;
    function Harness() {
      const { uploadFileFromPath } = useSessionFileSystem();
      uploadFn = uploadFileFromPath;
      return null;
    }

    await act(async () => {
      root.render(React.createElement(Harness));
    });

    await act(async () => {
      await uploadFn!("/local/config.json");
    });

    expect(vi.mocked(sessionUploadLocalFile)).toHaveBeenCalledWith(
      "sess-1",
      "/local/config.json",
      "/config.json",
      false
    );
  });

  it("does nothing when sessionFileBrowserId is null", async () => {
    useAppStore.setState({ sessionFileBrowserId: null });
    seedFileBrowsers({
      session: { path: "/remote/dir", entries: [], loading: false, error: null },
    });

    let uploadFn: ((path: string) => Promise<void>) | undefined;
    function Harness() {
      const { uploadFileFromPath } = useSessionFileSystem();
      uploadFn = uploadFileFromPath;
      return null;
    }

    await act(async () => {
      root.render(React.createElement(Harness));
    });

    await act(async () => {
      await uploadFn!("/local/file.txt");
    });

    expect(vi.mocked(sessionUploadLocalFile)).not.toHaveBeenCalled();
  });
});

describe("useSessionFileSystem — store integration", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("sessionFileBrowserId starts as null", () => {
    expect(useAppStore.getState().sessionFileBrowserId).toBeNull();
  });

  it("the session pane path starts at /", () => {
    expect(currentFileBrowsersView().session.path).toBe("/");
  });

  it("isConnected is false when sessionFileBrowserId is null", () => {
    const { sessionFileBrowserId } = useAppStore.getState();
    expect(sessionFileBrowserId).toBeNull();
    // isConnected = sessionFileBrowserId !== null
    expect(sessionFileBrowserId !== null).toBe(false);
  });
});

// SFTP-capability gating (#2421): an SFTP-backed session (SSH) drives the
// dedicated transfer channel + VS Code remote open; a byte-based backend
// (Docker / FTP / agent) falls back to session_read_file / session_write_file
// and has no VS Code remote open. The transport is detected by the
// session_has_exec_capability probe (resolve → SFTP-backed, reject → byte-based).
import {
  sessionDownload,
  sessionUpload,
  sessionCopyRemote,
  sessionVscodeOpenRemote,
  sessionReadFile,
  sessionHasExecCapability,
  sessionSupportsRemoteCopy,
  sessionSupportsTransferQueue,
} from "@/services/api";
import { dispatchTransferIntentBestEffort } from "@/store/transfersBridge";
import { toast } from "@/components/ui";

describe("useSessionFileSystem — SFTP-backed transport (probe resolves)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    // Resolve → the session is SFTP-backed (the boolean is exec capability).
    vi.mocked(sessionHasExecCapability).mockResolvedValue(true);
    vi.mocked(sessionSupportsRemoteCopy).mockResolvedValue(true);
    // SFTP is queue-capable, so download/upload route through the queue engine.
    vi.mocked(sessionSupportsTransferQueue).mockResolvedValue(true);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  type SessionFs = ReturnType<typeof useSessionFileSystem>;

  async function mountHook(): Promise<SessionFs> {
    useAppStore.setState({ sessionFileBrowserId: "ssh-1" });
    seedFileBrowsers({
      session: { path: "/remote/dir", entries: [], loading: false, error: null },
    });
    let api: SessionFs | undefined;
    function Harness() {
      api = useSessionFileSystem();
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    // Flush the capability probe so sftpCapable settles before the action runs.
    await act(async () => {
      await Promise.resolve();
    });
    return api!;
  }

  it("routes a file download through the dedicated session_download channel", async () => {
    await mountHook();
    await act(async () => {
      await downloadSessionEntryTo(
        { sessionId: "ssh-1", queueCapable: true },
        REMOTE_FILE,
        "/local",
        { overwrite: true }
      );
    });
    expect(vi.mocked(sessionDownload)).toHaveBeenCalledWith(
      "ssh-1",
      "/remote/dir/file.txt",
      "/local/file.txt",
      true,
      expect.any(Function)
    );
    expect(vi.mocked(sessionReadFile)).not.toHaveBeenCalled();
  });

  it("hands every picked file to the given batch upload at once (#6165, #6521)", async () => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    vi.mocked(open).mockResolvedValueOnce(["/local/a.txt", "/local/b.txt", "/local/c.txt"]);
    const api = await mountHook();
    const uploadMany = vi.fn(async (_paths: string[]) => {});
    await act(async () => {
      await api.uploadFile(uploadMany);
    });
    expect(vi.mocked(open)).toHaveBeenCalledWith(expect.objectContaining({ multiple: true }));
    expect(uploadMany).toHaveBeenCalledTimes(1);
    expect(uploadMany).toHaveBeenCalledWith(["/local/a.txt", "/local/b.txt", "/local/c.txt"]);
  });

  it("uploads nothing when the picker is cancelled (#6165)", async () => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    vi.mocked(open).mockResolvedValueOnce(null);
    const api = await mountHook();
    const upload = vi.fn(async () => {});
    await act(async () => {
      await api.uploadFile(upload);
    });
    expect(upload).not.toHaveBeenCalled();
  });

  it("routes uploadFileFromPath through the dedicated session_upload channel", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.uploadFileFromPath("/local/data.csv");
    });
    expect(vi.mocked(sessionUpload)).toHaveBeenCalledWith(
      "ssh-1",
      "/local/data.csv",
      "/remote/dir/data.csv",
      false,
      expect.any(Function)
    );
  });

  it("seeds an upload of a multi-file batch under the batch's group (#9402)", async () => {
    const group = { id: "batch-1", name: "2 files", destination: "/remote/dir" };
    vi.mocked(sessionUpload).mockImplementationOnce(async (_s, _l, _r, _o, onRegistered) => {
      onRegistered?.("t-up");
      return 0;
    });
    const api = await mountHook();
    await act(async () => {
      await api.uploadFileFromPath("/local/data.csv", { group });
    });
    expect(vi.mocked(dispatchTransferIntentBestEffort)).toHaveBeenCalledWith(
      "transfer.seed",
      expect.objectContaining({ seed: expect.objectContaining({ id: "t-up", group }) })
    );
  });

  // An upload replaces an existing file only once the user confirmed it
  // (#7734); a refusal reaches the caller, whose prompt then re-opens.
  it("uploads without replacing unless Replace was confirmed (#7734)", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.uploadFileFromPath("/local/data.csv");
      await api.uploadFileFromPath("/local/data.csv", { overwrite: true });
    });
    expect(vi.mocked(sessionUpload).mock.calls.map((c) => c[3])).toEqual([false, true]);
  });

  it("hands a no-clobber refusal back to the caller (#7734)", async () => {
    const api = await mountHook();
    vi.mocked(sessionUpload).mockRejectedValueOnce(
      new Error("/remote/dir/data.csv already exists; it was not replaced")
    );
    let refusal: unknown = null;
    await act(async () => {
      await api.uploadFileFromPath("/local/data.csv").catch((err: unknown) => {
        refusal = err;
      });
    });
    expect(String(refusal)).toMatch(/already exists/);
  });

  it("downloads over an existing file only after a confirmed Replace (#7734)", async () => {
    await mountHook();
    await act(async () => {
      await downloadSessionEntryTo(
        { sessionId: "ssh-1", queueCapable: true },
        REMOTE_FILE,
        "/local"
      );
      await downloadSessionEntryTo(
        { sessionId: "ssh-1", queueCapable: true },
        REMOTE_FILE,
        "/local",
        { overwrite: true }
      );
    });
    expect(vi.mocked(sessionDownload).mock.calls.map((c) => c[3])).toEqual([false, true]);
  });

  it("wires openInVscode to session_vscode_open_remote", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.openInVscode("/remote/dir/file.txt");
    });
    expect(vi.mocked(sessionVscodeOpenRemote)).toHaveBeenCalledWith(
      "ssh-1",
      "/remote/dir/file.txt"
    );
  });

  // A session→session copy between two SFTP-backed sessions streams
  // directly source→destination through the desktop as ONE tracked transfer —
  // no local temp file, no byte round-trip. This replaces the pre-PROD-0013
  // download-to-temp + upload dance (two rows + a local disk copy, #2469). The
  // single row seeds the region-fed queue keyed on the destination, with the
  // destination remote path (#1531) and user-facing file name (#1573).
  it("routes an SFTP session→session copy through a single direct remote copy", async () => {
    // sessionCopyRemote seeds the queue only once the backend returns the
    // transfer id (onRegistered), so fire it to exercise the seed path.
    vi.mocked(sessionCopyRemote).mockImplementation(
      async (_ss, _sp, _ds, _dp, _o, onRegistered) => {
        onRegistered?.("t-copy");
        return 0;
      }
    );

    const api = await mountHook();
    await act(async () => {
      useAppStore.getState().setFileClipboard({
        entries: [
          {
            name: "file.bin",
            path: "/remote/src/file.bin",
            isDirectory: false,
            size: 10,
            modified: "",
            permissions: null,
            writable: null,
          },
        ],
        operation: "copy",
        sourceMode: "session",
        sourcePath: "/remote/src",
        terminalSessionId: "ssh-1",
      });
    });

    await act(async () => {
      await api.pasteEntry();
    });

    // ONE direct source→destination copy — no temp download/upload legs.
    expect(vi.mocked(sessionCopyRemote)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sessionCopyRemote)).toHaveBeenCalledWith(
      "ssh-1",
      "/remote/src/file.bin",
      "ssh-1",
      "/remote/dir/file.bin",
      false,
      expect.any(Function)
    );
    expect(vi.mocked(sessionDownload)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionUpload)).not.toHaveBeenCalled();

    // Exactly one tracked row, keyed on the destination (where the file lands),
    // named/pathed from the destination remote path — not a temp copy.
    expect(vi.mocked(dispatchTransferIntentBestEffort)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(dispatchTransferIntentBestEffort)).toHaveBeenCalledWith("transfer.seed", {
      seed: {
        id: "t-copy",
        sessionId: "ssh-1",
        direction: "upload",
        name: "file.bin",
        path: "/remote/dir/file.bin",
      },
    });

    // No local staging file, and the byte round-trip is not used.
    expect(vi.mocked(sessionReadFile)).not.toHaveBeenCalled();

    // #2906: the tracked SFTP path defers its terminal toast to the
    // transfer-progress event path, so the paste helper must NOT raise its own
    // success toast (no double-toast).
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
  });

  // A cross-session SFTP↔SFTP paste routes the direct copy between the two
  // distinct sessions (source id ≠ destination id) exactly once.
  it("routes a cross-session SFTP copy directly between the two sessions", async () => {
    vi.mocked(sessionCopyRemote).mockResolvedValue(0);

    const api = await mountHook();
    await act(async () => {
      useAppStore.getState().setFileClipboard({
        entries: [
          {
            name: "file.bin",
            path: "/remote/src/file.bin",
            isDirectory: false,
            size: 10,
            modified: "",
            permissions: null,
            writable: null,
          },
        ],
        operation: "copy",
        sourceMode: "session",
        sourcePath: "/remote/src",
        terminalSessionId: "ssh-src",
      });
    });

    await act(async () => {
      await api.pasteEntry();
    });

    // Cross-session: read from ssh-src, write to the active ssh-1 destination.
    expect(vi.mocked(sessionCopyRemote)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sessionCopyRemote)).toHaveBeenCalledWith(
      "ssh-src",
      "/remote/src/file.bin",
      "ssh-1",
      "/remote/dir/file.bin",
      false,
      expect.any(Function)
    );
    expect(vi.mocked(sessionReadFile)).not.toHaveBeenCalled();
  });
});

describe("useSessionFileSystem — byte-based transport (probe rejects)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    // Reject → the session is byte-based (Docker / agent).
    vi.mocked(sessionHasExecCapability).mockRejectedValue(new Error("not sftp-backed"));
    vi.mocked(sessionSupportsRemoteCopy).mockResolvedValue(false);
    // Not queue-capable → transfers use the blocking byte-based fallback.
    vi.mocked(sessionSupportsTransferQueue).mockResolvedValue(false);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  type SessionFs = ReturnType<typeof useSessionFileSystem>;

  async function mountHook(): Promise<SessionFs> {
    useAppStore.setState({ sessionFileBrowserId: "docker-1" });
    seedFileBrowsers({
      session: { path: "/remote/dir", entries: [], loading: false, error: null },
    });
    let api: SessionFs | undefined;
    function Harness() {
      api = useSessionFileSystem();
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    await act(async () => {
      await Promise.resolve();
    });
    return api!;
  }

  it("falls back to a backend byte copy for a file download (no dedicated channel)", async () => {
    await mountHook();
    await act(async () => {
      await downloadSessionEntryTo(
        { sessionId: "docker-1", queueCapable: false },
        REMOTE_FILE,
        "/local",
        { overwrite: true }
      );
    });
    expect(vi.mocked(sessionDownloadToLocalFile)).toHaveBeenCalledWith(
      "docker-1",
      "/remote/dir/file.txt",
      "/local/file.txt",
      true
    );
    expect(vi.mocked(sessionDownload)).not.toHaveBeenCalled();
  });

  // A byte-based download is a blocking round-trip with no
  // transfer-progress event, so it must surface its own success/error toast.
  it("surfaces a success toast when a byte-based download succeeds", async () => {
    await mountHook();
    await act(async () => {
      await downloadSessionEntryTo(
        { sessionId: "docker-1", queueCapable: false },
        REMOTE_FILE,
        "/local",
        { overwrite: true }
      );
    });
    expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(toast.success).mock.calls[0][0])).toContain("file.txt");
    expect(vi.mocked(toast.failure)).not.toHaveBeenCalled();
  });

  it("surfaces an error toast when a byte-based download fails", async () => {
    vi.mocked(sessionDownloadToLocalFile).mockRejectedValueOnce(new Error("permission denied"));
    await mountHook();
    await act(async () => {
      await downloadSessionEntryTo(
        { sessionId: "docker-1", queueCapable: false },
        REMOTE_FILE,
        "/local",
        { overwrite: true }
      );
    });
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.failure)).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(toast.failure).mock.calls[0][0].reason)).toContain("permission denied");
  });

  it("makes openInVscode a no-op (VS Code remote open unavailable)", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.openInVscode("/remote/dir/file.txt");
    });
    expect(vi.mocked(sessionVscodeOpenRemote)).not.toHaveBeenCalled();
  });

  // #2906: a byte-based upload is a blocking round-trip with no
  // transfer-progress event, so it must surface its own success/error toast
  // rather than completing silently.
  it("surfaces a success toast when a byte-based upload succeeds", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.uploadFileFromPath("/local/data.csv");
    });
    expect(vi.mocked(sessionUploadLocalFile)).toHaveBeenCalledWith(
      "docker-1",
      "/local/data.csv",
      "/remote/dir/data.csv",
      false
    );
    expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(toast.success).mock.calls[0][0])).toContain("data.csv");
    expect(vi.mocked(toast.failure)).not.toHaveBeenCalled();
  });

  it("surfaces an error toast when a byte-based upload fails", async () => {
    vi.mocked(sessionUploadLocalFile).mockRejectedValueOnce(new Error("disk full"));
    const api = await mountHook();
    await act(async () => {
      await api.uploadFileFromPath("/local/data.csv");
    });
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.failure)).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(toast.failure).mock.calls[0][0].reason)).toContain("disk full");
  });

  // #2906: a byte-based paste has no dedicated channel, so the previous
  // event-deferring wrapper left success silent — it must now toast itself.
  it("surfaces a success toast when a byte-based paste succeeds", async () => {
    const api = await mountHook();
    await act(async () => {
      useAppStore.getState().setFileClipboard({
        entries: [
          {
            name: "file.bin",
            path: "/remote/src/file.bin",
            isDirectory: false,
            size: 10,
            modified: "",
            permissions: null,
            writable: null,
          },
        ],
        operation: "copy",
        sourceMode: "session",
        sourcePath: "/remote/src",
        terminalSessionId: "docker-1",
      });
    });

    await act(async () => {
      await api.pasteEntry();
    });

    expect(vi.mocked(sessionWriteFile)).toHaveBeenCalledWith(
      "docker-1",
      "/remote/dir/file.bin",
      expect.any(Uint8Array),
      false
    );
    expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(toast.success).mock.calls[0][0])).toContain("file.bin");
    expect(vi.mocked(toast.failure)).not.toHaveBeenCalled();
  });

  it("surfaces an error toast when a byte-based paste fails", async () => {
    vi.mocked(sessionReadFile).mockRejectedValueOnce(new Error("no such file"));
    const api = await mountHook();
    await act(async () => {
      useAppStore.getState().setFileClipboard({
        entries: [
          {
            name: "file.bin",
            path: "/remote/src/file.bin",
            isDirectory: false,
            size: 10,
            modified: "",
            permissions: null,
            writable: null,
          },
        ],
        operation: "copy",
        sourceMode: "session",
        sourcePath: "/remote/src",
        terminalSessionId: "docker-1",
      });
    });

    await act(async () => {
      await api.pasteEntry();
    });

    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.failure)).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(toast.failure).mock.calls[0][0].reason)).toContain("no such file");
  });

  // #3458: a failed plain paste must resolve (never an unhandled rejection),
  // report the typed error, and keep a cut clipboard so the user can retry.
  it("resolves a failed same-session cut paste and keeps the cut clipboard", async () => {
    vi.mocked(sessionRenameFile).mockRejectedValueOnce(new Error("permission denied"));
    const api = await mountHook();
    await act(async () => {
      useAppStore.getState().setFileClipboard({
        entries: [
          {
            name: "file.bin",
            path: "/remote/src/file.bin",
            isDirectory: false,
            size: 10,
            modified: "",
            permissions: null,
            writable: null,
          },
        ],
        operation: "cut",
        sourceMode: "session",
        sourcePath: "/remote/src",
        terminalSessionId: "docker-1",
      });
    });

    await act(async () => {
      await expect(api.pasteEntry()).resolves.toBeUndefined();
    });

    expect(vi.mocked(toast.failure)).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(toast.failure).mock.calls[0][0].reason)).toContain("permission denied");
    expect(currentFileBrowsersView().clipboard?.operation).toBe("cut");
  });

  // #3458: a file picker that fails to open is reported, not rejected unhandled.
  it("reports an upload file picker that fails to open", async () => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    vi.mocked(open).mockRejectedValueOnce(new Error("dialog unavailable"));
    const api = await mountHook();
    await act(async () => {
      await expect(api.uploadFile()).resolves.toBeUndefined();
    });
    expect(vi.mocked(toast.failure)).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Couldn't upload",
        reason: expect.objectContaining({ message: "dialog unavailable" }),
      })
    );
    expect(vi.mocked(sessionUploadLocalFile)).not.toHaveBeenCalled();
  });

  // #2469: a byte-based backend has no dedicated transfer channel, so a
  // session→session copy stays a read/write round-trip (no tracked transfer).
  it("falls back to read/write for a session→session copy (no tracked transfer)", async () => {
    const api = await mountHook();
    await act(async () => {
      useAppStore.getState().setFileClipboard({
        entries: [
          {
            name: "file.bin",
            path: "/remote/src/file.bin",
            isDirectory: false,
            size: 10,
            modified: "",
            permissions: null,
            writable: null,
          },
        ],
        operation: "copy",
        sourceMode: "session",
        sourcePath: "/remote/src",
        terminalSessionId: "docker-1",
      });
    });

    await act(async () => {
      await api.pasteEntry();
    });

    expect(vi.mocked(sessionReadFile)).toHaveBeenCalledWith("docker-1", "/remote/src/file.bin");
    expect(vi.mocked(sessionWriteFile)).toHaveBeenCalledWith(
      "docker-1",
      "/remote/dir/file.bin",
      expect.any(Uint8Array),
      false
    );
    expect(vi.mocked(sessionDownload)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionUpload)).not.toHaveBeenCalled();
  });

  // #3586: a Docker session is not SFTP-backed but can stream, so a copy
  // between two Docker sessions is ONE tracked remote copy, not a whole-file
  // in-memory round trip.
  it("streams a Docker session→session copy as one tracked remote copy", async () => {
    vi.mocked(sessionSupportsRemoteCopy).mockResolvedValue(true);
    const api = await mountHook();
    await act(async () => {
      useAppStore.getState().setFileClipboard({
        entries: [
          {
            name: "file.bin",
            path: "/remote/src/file.bin",
            isDirectory: false,
            size: 10,
            modified: "",
            permissions: null,
            writable: null,
          },
        ],
        operation: "copy",
        sourceMode: "session",
        sourcePath: "/remote/src",
        terminalSessionId: "docker-src",
      });
    });

    await act(async () => {
      await api.pasteEntry();
    });

    expect(vi.mocked(sessionSupportsRemoteCopy)).toHaveBeenCalledWith("docker-src");
    expect(vi.mocked(sessionSupportsRemoteCopy)).toHaveBeenCalledWith("docker-1");
    expect(vi.mocked(sessionCopyRemote)).toHaveBeenCalledWith(
      "docker-src",
      "/remote/src/file.bin",
      "docker-1",
      "/remote/dir/file.bin",
      false,
      expect.any(Function)
    );
    expect(vi.mocked(sessionReadFile)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionWriteFile)).not.toHaveBeenCalled();
  });
});

// ── Mutation wiring: each transport-agnostic action targets the session id ─────
// createDirectory / createFile / delete / rename / setPermissions and the
// clipboard actions behave identically regardless of SFTP capability, so they
// are exercised once with a resolved (SFTP-backed) probe.
import {
  sessionMkdir,
  sessionDeleteFile,
  sessionRenameFile,
  sessionSetPermissions,
  sessionCreateSymlink,
} from "@/services/api";
import { encodeBytes, rawAddress, rawBytes } from "@/utils/rawPath";
import { sessionKeepsRawNames } from "@/services/api";

describe("useSessionFileSystem — mutation + clipboard wiring", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  type SessionFs = ReturnType<typeof useSessionFileSystem>;

  async function mountHook(path = "/remote/dir"): Promise<SessionFs> {
    useAppStore.setState({ sessionFileBrowserId: "ssh-1" });
    seedFileBrowsers({ session: { path, entries: [], loading: false, error: null } });
    let api: SessionFs | undefined;
    function Harness() {
      api = useSessionFileSystem();
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    await act(async () => {
      await Promise.resolve();
    });
    return api!;
  }

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    vi.mocked(sessionHasExecCapability).mockResolvedValue(true);
    vi.mocked(sessionSupportsRemoteCopy).mockResolvedValue(true);
    vi.mocked(sessionSupportsTransferQueue).mockResolvedValue(true);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("supportsPermissions tracks the session file-capability probe", async () => {
    vi.mocked(sessionFileCapabilities).mockResolvedValue({
      permissions: true,
      owner: true,
      symlink: true,
    });
    const api = await mountHook();
    expect(api.isConnected).toBe(true);
    expect(api.supportsPermissions).toBe(true);
  });

  it("createDirectory calls sessionMkdir with the joined remote path", async () => {
    const api = await mountHook("/remote/dir");
    await act(async () => {
      await api.createDirectory("sub");
    });
    expect(vi.mocked(sessionMkdir)).toHaveBeenCalledWith("ssh-1", "/remote/dir/sub");
  });

  it("createFile writes an empty byte array at the joined remote path", async () => {
    const api = await mountHook("/remote/dir");
    await act(async () => {
      await api.createFile("empty.txt");
    });
    expect(vi.mocked(sessionWriteFile)).toHaveBeenCalledWith(
      "ssh-1",
      "/remote/dir/empty.txt",
      [],
      false
    );
  });

  it("createFile writes over a file only after a confirmed Replace (#7743)", async () => {
    const api = await mountHook("/remote/dir");
    await act(async () => {
      await api.createFile("empty.txt", { overwrite: true });
    });
    expect(vi.mocked(sessionWriteFile).mock.calls[0][3]).toBe(true);
  });

  it("deleteEntry forwards the path to sessionDeleteFile", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.deleteEntry("/remote/dir/old", false);
    });
    expect(vi.mocked(sessionDeleteFile)).toHaveBeenCalledWith("ssh-1", "/remote/dir/old");
  });

  it("renameEntry rebuilds the sibling path from the parent directory", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.renameEntry("/remote/dir/old.txt", "new.txt");
    });
    expect(vi.mocked(sessionRenameFile)).toHaveBeenCalledWith(
      "ssh-1",
      "/remote/dir/old.txt",
      "/remote/dir/new.txt"
    );
  });

  it("renameEntry renames a raw-addressed entry into its shown folder (#7824)", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.renameEntry("/remote/dir/caf\uFFFD.txt", "cafe.txt", { source: "\u0000raw:abc" });
    });
    expect(vi.mocked(sessionRenameFile)).toHaveBeenCalledWith(
      "ssh-1",
      "\u0000raw:abc",
      "/remote/dir/cafe.txt"
    );
  });

  // A name that is not valid UTF-8, listed with its bytes by another session,
  // keeps those bytes onto a destination that holds names as bytes (an SFTP
  // server, an agent host) and is refused onto one that does not (#7946).
  describe("pasteEntry from another session — a name that is not valid UTF-8 (#7946)", () => {
    const utf8 = new TextEncoder();
    const bytesOf = (path: string) => Uint8Array.from([...utf8.encode(path), 0xe9]);
    const srcRaw = rawAddress(encodeBytes(bytesOf("/remote/src/caf")));
    const destRaw = rawAddress(encodeBytes(bytesOf("/remote/dir/caf")));
    const rawEntry: FileEntry = {
      name: "caf\uFFFD",
      path: srcRaw,
      rawPath: encodeBytes(bytesOf("/remote/src/caf")),
      undecodableName: true,
      isDirectory: false,
      size: 7,
      modified: "",
      permissions: null,
      writable: null,
    };

    async function pasteFrom(srcSession: string): Promise<void> {
      const api = await mountHook("/remote/dir");
      await act(async () => {
        useAppStore.getState().setFileClipboard({
          entries: [rawEntry],
          operation: "copy",
          sourceMode: "session",
          sourcePath: "/remote/src",
          terminalSessionId: srcSession,
        });
      });
      await act(async () => {
        await api.pasteEntry();
      });
    }

    it("copies it by its bytes onto a session that keeps raw names", async () => {
      vi.mocked(sessionKeepsRawNames).mockResolvedValue(true);
      await pasteFrom("sftp-src");
      expect(vi.mocked(sessionKeepsRawNames)).toHaveBeenCalledWith("ssh-1");
      expect(vi.mocked(sessionCopyRemote)).toHaveBeenCalledWith(
        "sftp-src",
        srcRaw,
        "ssh-1",
        destRaw,
        false,
        expect.any(Function)
      );
    });

    it("copies it by its bytes from an agent host through the byte round trip", async () => {
      vi.mocked(sessionKeepsRawNames).mockResolvedValue(true);
      vi.mocked(sessionSupportsRemoteCopy).mockImplementation(async (id) => id !== "agent-src");
      await pasteFrom("agent-src");
      expect(vi.mocked(sessionReadFile)).toHaveBeenCalledWith("agent-src", srcRaw);
      expect(vi.mocked(sessionWriteFile)).toHaveBeenCalledWith(
        "ssh-1",
        destRaw,
        expect.anything(),
        false
      );
    });

    it("refuses it onto a session that does not keep raw names", async () => {
      vi.mocked(sessionKeepsRawNames).mockResolvedValue(false);
      await pasteFrom("sftp-src");
      expect(vi.mocked(sessionCopyRemote)).not.toHaveBeenCalled();
      expect(vi.mocked(sessionWriteFile)).not.toHaveBeenCalled();
    });
  });

  // A folder below a name that is not valid UTF-8 is addressed by its bytes
  // (#7842); a child built by string concatenation appends to the base64 text
  // and the backend rejects it (#7865).
  describe("in a folder whose path is not valid UTF-8 (#7865)", () => {
    const utf8 = new TextEncoder();
    const rawDirBytes = Uint8Array.from([...utf8.encode("/remote/caf"), 0xe9]);
    const rawDir = rawAddress(encodeBytes(rawDirBytes));
    const childOf = (name: string) =>
      rawAddress(encodeBytes(Uint8Array.from([...rawDirBytes, ...utf8.encode(`/${name}`)])));

    it("createDirectory sends the folder's bytes joined with the name", async () => {
      const api = await mountHook(rawDir);
      await act(async () => {
        await api.createDirectory("sub");
      });
      expect(vi.mocked(sessionMkdir)).toHaveBeenCalledWith("ssh-1", childOf("sub"));
      expect(rawBytes(childOf("sub"))).not.toBeNull();
    });

    it("createFile sends the folder's bytes joined with the name", async () => {
      const api = await mountHook(rawDir);
      await act(async () => {
        await api.createFile("empty.txt");
      });
      expect(vi.mocked(sessionWriteFile)).toHaveBeenCalledWith(
        "ssh-1",
        childOf("empty.txt"),
        [],
        false
      );
    });

    it("createSymlink sends the folder's bytes joined with the link name", async () => {
      const api = await mountHook(rawDir);
      await act(async () => {
        await api.createSymlink("/target", "link");
      });
      expect(vi.mocked(sessionCreateSymlink)).toHaveBeenCalledWith(
        "ssh-1",
        "/target",
        childOf("link")
      );
    });

    it("a confirmed rename-and-replace sets the file aside under a decodable address", async () => {
      vi.mocked(sessionRenameFile).mockRejectedValueOnce(new Error("Failure"));
      vi.mocked(sessionListFiles).mockResolvedValueOnce([
        {
          name: "b.txt",
          path: childOf("b.txt"),
          isDirectory: false,
          size: 1,
          modified: "",
          permissions: null,
          writable: null,
        },
      ]);
      const api = await mountHook(rawDir);
      await act(async () => {
        await api.renameEntry(childOf("a.txt"), "b.txt", { overwrite: true });
      });
      const calls = vi.mocked(sessionRenameFile).mock.calls;
      expect(calls).toHaveLength(3);
      expect(calls[0]).toEqual(["ssh-1", childOf("a.txt"), childOf("b.txt")]);
      const aside = calls[1][2];
      expect(calls[1]).toEqual(["ssh-1", childOf("b.txt"), aside]);
      const asideBytes = rawBytes(aside);
      expect(asideBytes).not.toBeNull();
      const prefix = Uint8Array.from([...rawDirBytes, ...utf8.encode("/b.txt.termihub-replaced-")]);
      expect(Array.from(asideBytes!.subarray(0, prefix.length))).toEqual(Array.from(prefix));
      expect(new TextDecoder().decode(asideBytes!.subarray(prefix.length))).toMatch(/^\d+$/);
      expect(calls[2]).toEqual(["ssh-1", childOf("a.txt"), childOf("b.txt")]);
      expect(sessionDeleteFile).toHaveBeenCalledWith("ssh-1", aside);
    });
  });

  describe("renameEntry — confirmed replacement (#5157)", () => {
    const fileEntry = (name: string, isDirectory = false) => ({
      name,
      path: `/remote/dir/${name}`,
      isDirectory,
      size: 1,
      modified: "",
      permissions: null,
      writable: null,
    });

    it("does not retry an unconfirmed rename that fails", async () => {
      vi.mocked(sessionRenameFile).mockRejectedValueOnce(new Error("Failure"));
      const api = await mountHook();
      await expect(api.renameEntry("/remote/dir/a.txt", "b.txt")).rejects.toThrow("Failure");
      expect(sessionRenameFile).toHaveBeenCalledTimes(1);
      expect(sessionDeleteFile).not.toHaveBeenCalled();
    });

    it("moves an existing file aside, renames, then deletes the set-aside copy", async () => {
      // SFTP's rename refuses an existing target.
      vi.mocked(sessionRenameFile).mockRejectedValueOnce(new Error("Failure"));
      vi.mocked(sessionListFiles).mockResolvedValueOnce([fileEntry("b.txt")]);
      const api = await mountHook();
      await act(async () => {
        await api.renameEntry("/remote/dir/a.txt", "b.txt", { overwrite: true });
      });
      const calls = vi.mocked(sessionRenameFile).mock.calls;
      expect(calls).toHaveLength(3);
      const aside = calls[1][2];
      expect(calls[1]).toEqual(["ssh-1", "/remote/dir/b.txt", aside]);
      expect(aside).toMatch(/^\/remote\/dir\/b\.txt\.termihub-replaced-\d+$/);
      expect(calls[2]).toEqual(["ssh-1", "/remote/dir/a.txt", "/remote/dir/b.txt"]);
      expect(sessionDeleteFile).toHaveBeenCalledWith("ssh-1", aside);
    });

    it("restores the set-aside file when the retried rename fails too", async () => {
      vi.mocked(sessionRenameFile)
        .mockRejectedValueOnce(new Error("Failure"))
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error("permission denied"));
      vi.mocked(sessionListFiles).mockResolvedValueOnce([fileEntry("b.txt")]);
      const api = await mountHook();
      await expect(
        api.renameEntry("/remote/dir/a.txt", "b.txt", { overwrite: true })
      ).rejects.toThrow("permission denied");
      const calls = vi.mocked(sessionRenameFile).mock.calls;
      const aside = calls[1][2];
      expect(calls[3]).toEqual(["ssh-1", aside, "/remote/dir/b.txt"]);
      expect(sessionDeleteFile).not.toHaveBeenCalled();
    });

    it("never moves an existing folder aside", async () => {
      vi.mocked(sessionRenameFile).mockRejectedValueOnce(new Error("Failure"));
      vi.mocked(sessionListFiles).mockResolvedValueOnce([fileEntry("b", true)]);
      const api = await mountHook();
      await expect(api.renameEntry("/remote/dir/a", "b", { overwrite: true })).rejects.toThrow(
        "Failure"
      );
      expect(sessionRenameFile).toHaveBeenCalledTimes(1);
      expect(sessionDeleteFile).not.toHaveBeenCalled();
    });
  });

  it("uploadFileFromPath writes under a Keep Both name (#5157)", async () => {
    const api = await mountHook("/remote/dir");
    await act(async () => {
      await api.uploadFileFromPath("/local/report.txt", { destName: "report (1).txt" });
    });
    expect(vi.mocked(sessionUpload)).toHaveBeenCalledWith(
      "ssh-1",
      "/local/report.txt",
      "/remote/dir/report (1).txt",
      false,
      expect.any(Function)
    );
  });

  it("setPermissions forwards session id, path and mode", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.setPermissions("/remote/dir/script.sh", 0o750);
    });
    expect(vi.mocked(sessionSetPermissions)).toHaveBeenCalledWith(
      "ssh-1",
      "/remote/dir/script.sh",
      0o750
    );
  });

  it("copyEntry stores a session copy clipboard tagged with the session id", async () => {
    const api = await mountHook("/remote/dir");
    act(() => {
      api.copyEntry([
        {
          name: "a.txt",
          path: "/remote/dir/a.txt",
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
    expect(clip?.sourceMode).toBe("session");
    expect(clip?.terminalSessionId).toBe("ssh-1");
    expect(clip?.sourcePath).toBe("/remote/dir");
  });

  it("cutEntry stores a session cut clipboard", async () => {
    const api = await mountHook("/remote/dir");
    act(() => {
      api.cutEntry([
        {
          name: "a.txt",
          path: "/remote/dir/a.txt",
          isDirectory: false,
          size: 1,
          modified: "",
          permissions: null,
          writable: null,
        },
      ]);
    });
    expect(currentFileBrowsersView().clipboard?.operation).toBe("cut");
  });

  it("pasteEntry moves a same-session cut via a single sessionRenameFile", async () => {
    const api = await mountHook("/remote/dir");
    await act(async () => {
      useAppStore.getState().setFileClipboard({
        entries: [
          {
            name: "a.txt",
            path: "/remote/src/a.txt",
            isDirectory: false,
            size: 1,
            modified: "",
            permissions: null,
            writable: null,
          },
        ],
        operation: "cut",
        sourceMode: "session",
        sourcePath: "/remote/src",
        terminalSessionId: "ssh-1",
      });
    });
    await act(async () => {
      await api.pasteEntry();
    });
    expect(vi.mocked(sessionRenameFile)).toHaveBeenCalledWith(
      "ssh-1",
      "/remote/src/a.txt",
      "/remote/dir/a.txt"
    );
    expect(currentFileBrowsersView().clipboard).toBeNull();
  });

  // #9600: a move within the session gets one toast, with Undo that renames back.
  it("pasteEntry of a same-session move offers one Undo that renames every item back", async () => {
    const api = await mountHook("/remote/dir");
    const entry = (name: string, dir = "/remote/src"): FileEntry => ({
      name,
      path: `${dir}/${name}`,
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
          sourceMode: "session",
          sourcePath: "/remote/src",
          terminalSessionId: "ssh-1",
        },
        destDir: "/remote/dir",
        verb: "Move",
      });
    });
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.info)).toHaveBeenCalledTimes(1);
    const [message, options] = vi.mocked(toast.info).mock.calls[0] as unknown as [
      string,
      { action: { label: string; onClick: () => void } },
    ];
    expect(message).toBe("Moved 2 items to /remote/dir");
    expect(options.action.label).toBe("Undo");

    listFilesMock.mockImplementation((_s: string, dir: string) =>
      Promise.resolve(dir === "/remote/dir" ? [entry("a.txt", dir), entry("b.txt", dir)] : [])
    );
    vi.mocked(sessionRenameFile).mockClear();
    await act(async () => {
      options.action.onClick();
      await new Promise((r) => setImmediate(r));
    });
    expect(vi.mocked(sessionRenameFile)).toHaveBeenCalledWith(
      "ssh-1",
      "/remote/dir/a.txt",
      "/remote/src/a.txt"
    );
    expect(vi.mocked(sessionRenameFile)).toHaveBeenCalledWith(
      "ssh-1",
      "/remote/dir/b.txt",
      "/remote/src/b.txt"
    );
    listFilesMock.mockImplementation(() => Promise.resolve([]));
  });

  it("pasteEntry with an explicit clipboard + destDir renames into that folder and keeps the user clipboard", async () => {
    const api = await mountHook("/remote/dir");
    await act(async () => {
      useAppStore.getState().setFileClipboard(null);
    });
    await act(async () => {
      await api.pasteEntry({
        clipboard: {
          entries: [
            {
              name: "a.txt",
              path: "/remote/dir/a.txt",
              isDirectory: false,
              size: 1,
              modified: "",
              permissions: null,
              writable: null,
            },
          ],
          operation: "cut",
          sourceMode: "session",
          sourcePath: "/remote/dir",
          terminalSessionId: "ssh-1",
        },
        destDir: "/remote/dir/sub",
        verb: "Move",
      });
    });
    expect(vi.mocked(sessionRenameFile)).toHaveBeenCalledWith(
      "ssh-1",
      "/remote/dir/a.txt",
      "/remote/dir/sub/a.txt"
    );
    expect(currentFileBrowsersView().clipboard).toBeNull();
  });

  it("pasteEntry uploads a local→session clipboard over the SFTP channel", async () => {
    const api = await mountHook("/remote/dir");
    await act(async () => {
      useAppStore.getState().setFileClipboard({
        entries: [
          {
            name: "a.txt",
            path: "/local/a.txt",
            isDirectory: false,
            size: 1,
            modified: "",
            permissions: null,
            writable: null,
          },
        ],
        operation: "copy",
        sourceMode: "local",
        sourcePath: "/local",
      });
    });
    await act(async () => {
      await api.pasteEntry();
    });
    expect(vi.mocked(sessionUpload)).toHaveBeenCalledWith(
      "ssh-1",
      "/local/a.txt",
      "/remote/dir/a.txt",
      false,
      expect.any(Function)
    );
  });

  it("navigateTo commits the target path to the session pane", async () => {
    const api = await mountHook("/remote/dir");
    await act(async () => {
      api.navigateTo("/remote/other");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(currentFileBrowsersView().session.path).toBe("/remote/other");
  });
});

// An FTP session is a queue-capable byte backend — the exec probe
// REJECTS (it is not SFTP-backed, so no VS Code / chmod), but the
// session_supports_transfer_queue probe RESOLVES true, so download/upload route
// through the rich queue engine (session_download / session_upload) exactly like
// SFTP rather than the blocking byte-based fallback. Critically, the frontend
// passes only the session id + paths — never the FTP config/credentials, which
// the backend resolves server-side.
describe("useSessionFileSystem — FTP transport (queue-capable, not SFTP)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    // Not SFTP-backed → no exec channel (no VS Code / chmod)…
    vi.mocked(sessionHasExecCapability).mockRejectedValue(new Error("not sftp-backed"));
    vi.mocked(sessionSupportsRemoteCopy).mockResolvedValue(false);
    // …but FTP IS queue-capable → download/upload use the rich queue engine.
    vi.mocked(sessionSupportsTransferQueue).mockResolvedValue(true);
    // FTP has no chmod / chown / symlink (#4353).
    vi.mocked(sessionFileCapabilities).mockResolvedValue({
      permissions: false,
      owner: false,
      symlink: false,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  type SessionFs = ReturnType<typeof useSessionFileSystem>;

  async function mountHook(): Promise<SessionFs> {
    useAppStore.setState({ sessionFileBrowserId: "ftp-1" });
    seedFileBrowsers({
      session: { path: "/remote/dir", entries: [], loading: false, error: null },
    });
    let api: SessionFs | undefined;
    function Harness() {
      api = useSessionFileSystem();
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    // Flush both capability probes so transferQueueCapable settles.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    return api!;
  }

  it("routes a file download through the queue engine (session_download), not the byte fallback", async () => {
    await mountHook();
    await act(async () => {
      await downloadSessionEntryTo(
        { sessionId: "ftp-1", queueCapable: true },
        REMOTE_FILE,
        "/local",
        { overwrite: true }
      );
    });
    // Queue path, with only session id + paths — no FTP config/credentials.
    expect(vi.mocked(sessionDownload)).toHaveBeenCalledWith(
      "ftp-1",
      "/remote/dir/file.txt",
      "/local/file.txt",
      true,
      expect.any(Function)
    );
    expect(vi.mocked(sessionDownload).mock.calls[0]).toHaveLength(5);
    expect(vi.mocked(sessionReadFile)).not.toHaveBeenCalled();
  });

  it("routes uploadFileFromPath through the queue engine (session_upload), not the byte fallback", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.uploadFileFromPath("/local/data.csv");
    });
    expect(vi.mocked(sessionUpload)).toHaveBeenCalledWith(
      "ftp-1",
      "/local/data.csv",
      "/remote/dir/data.csv",
      false,
      expect.any(Function)
    );
    // Only session id, paths and the Replace decision cross the boundary —
    // never the FTP config.
    expect(vi.mocked(sessionUpload).mock.calls[0]).toHaveLength(5);
    expect(vi.mocked(sessionWriteFile)).not.toHaveBeenCalled();
  });

  it("routes a local→session paste upload through the queue engine", async () => {
    const api = await mountHook();
    await act(async () => {
      useAppStore.getState().setFileClipboard({
        entries: [
          {
            name: "a.txt",
            path: "/local/a.txt",
            isDirectory: false,
            size: 1,
            modified: "",
            permissions: null,
            writable: null,
          },
        ],
        operation: "copy",
        sourceMode: "local",
        sourcePath: "/local",
      });
    });
    await act(async () => {
      await api.pasteEntry();
    });
    expect(vi.mocked(sessionUpload)).toHaveBeenCalledWith(
      "ftp-1",
      "/local/a.txt",
      "/remote/dir/a.txt",
      false,
      expect.any(Function)
    );
    expect(vi.mocked(sessionWriteFile)).not.toHaveBeenCalled();
  });

  it("leaves VS Code remote open unavailable (FTP is not SFTP-backed)", async () => {
    const api = await mountHook();
    await act(async () => {
      await api.openInVscode("/remote/dir/file.txt");
    });
    expect(vi.mocked(sessionVscodeOpenRemote)).not.toHaveBeenCalled();
    // FTP's capability probe reports no chmod/chown/symlink.
    expect(api.supportsPermissions).toBe(false);
  });
});

// Pasting a DIRECTORY must copy the whole subtree, not silently drop
// its contents. Same-backend copies route through the recursive server-side
// `copy()` capability (#3201, `session_copy`); cross-session / byte-based /
// local→session pastes recreate the destination tree (`session_mkdir`) and copy
// each child, reusing the session transfer queue (#3237).
import {
  sessionCopy,
  sessionListFiles,
  localListDir,
  folderPasteBegin,
  folderPasteEnd,
} from "@/services/api";
import type { FileEntry } from "@/types/connection";

function dirEntry(name: string, path: string): FileEntry {
  return {
    name,
    path,
    isDirectory: true,
    size: 0,
    modified: "",
    permissions: null,
    writable: null,
  };
}
function fileEntry(name: string, path: string): FileEntry {
  return {
    name,
    path,
    isDirectory: false,
    size: 1,
    modified: "",
    permissions: null,
    writable: null,
  };
}

describe("useSessionFileSystem — recursive directory paste", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  type SessionFs = ReturnType<typeof useSessionFileSystem>;

  async function mountHook(sessionId: string): Promise<SessionFs> {
    useAppStore.setState({ sessionFileBrowserId: sessionId });
    seedFileBrowsers({
      session: { path: "/remote/dir", entries: [], loading: false, error: null },
    });
    let api: SessionFs | undefined;
    function Harness() {
      api = useSessionFileSystem();
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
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

  it("routes a same-session SFTP directory copy through the recursive copy() capability", async () => {
    vi.mocked(sessionHasExecCapability).mockResolvedValue(true);
    vi.mocked(sessionSupportsRemoteCopy).mockResolvedValue(true);
    vi.mocked(sessionSupportsTransferQueue).mockResolvedValue(true);
    const api = await mountHook("ssh-1");
    await act(async () => {
      useAppStore.getState().setFileClipboard({
        entries: [dirEntry("folder", "/remote/src/folder")],
        operation: "copy",
        sourceMode: "session",
        sourcePath: "/remote/src",
        terminalSessionId: "ssh-1",
      });
    });

    await act(async () => {
      await api.pasteEntry();
    });

    // ONE server-side recursive copy — no per-file enumeration, no single-file
    // stream of the directory path (the pre-fix silent-skip bug).
    expect(vi.mocked(sessionCopy)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sessionCopy)).toHaveBeenCalledWith(
      "ssh-1",
      "/remote/src/folder",
      "/remote/dir/folder"
    );
    expect(vi.mocked(sessionCopyRemote)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionReadFile)).not.toHaveBeenCalled();
    // The source directory is never enumerated — the copy is one server-side op.
    // (A post-paste refresh may list the *destination* dir, which is fine.)
    expect(vi.mocked(sessionListFiles)).not.toHaveBeenCalledWith(
      expect.anything(),
      "/remote/src/folder"
    );
    // Untracked single op → the paste helper owns the success toast.
    expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(1);
    // One backend op cannot be half-done → no folder-paste manifest (#3630).
    expect(vi.mocked(folderPasteBegin)).not.toHaveBeenCalled();
  });

  it("recursively copies a cross-session SFTP directory, recreating the tree and copying each file", async () => {
    vi.mocked(sessionHasExecCapability).mockResolvedValue(true);
    vi.mocked(sessionSupportsRemoteCopy).mockResolvedValue(true);
    vi.mocked(sessionSupportsTransferQueue).mockResolvedValue(true);
    vi.mocked(sessionCopyRemote).mockResolvedValue(0);
    vi.mocked(sessionListFiles).mockImplementation(async (_id, path) => {
      if (path === "/remote/src/folder") {
        return [
          fileEntry("a.txt", "/remote/src/folder/a.txt"),
          dirEntry("sub", "/remote/src/folder/sub"),
        ];
      }
      if (path === "/remote/src/folder/sub") {
        return [fileEntry("b.txt", "/remote/src/folder/sub/b.txt")];
      }
      return [];
    });

    const api = await mountHook("ssh-1");
    await act(async () => {
      useAppStore.getState().setFileClipboard({
        entries: [dirEntry("folder", "/remote/src/folder")],
        operation: "copy",
        sourceMode: "session",
        sourcePath: "/remote/src",
        terminalSessionId: "ssh-src",
      });
    });

    await act(async () => {
      await api.pasteEntry();
    });

    // No same-backend fast path across two sessions.
    expect(vi.mocked(sessionCopy)).not.toHaveBeenCalled();
    // Destination tree recreated.
    expect(vi.mocked(sessionMkdir)).toHaveBeenCalledWith("ssh-1", "/remote/dir/folder");
    expect(vi.mocked(sessionMkdir)).toHaveBeenCalledWith("ssh-1", "/remote/dir/folder/sub");
    // Each file streamed directly source→destination (both SFTP-backed).
    expect(vi.mocked(sessionCopyRemote)).toHaveBeenCalledWith(
      "ssh-src",
      "/remote/src/folder/a.txt",
      "ssh-1",
      "/remote/dir/folder/a.txt",
      false,
      expect.any(Function)
    );
    expect(vi.mocked(sessionCopyRemote)).toHaveBeenCalledWith(
      "ssh-src",
      "/remote/src/folder/sub/b.txt",
      "ssh-1",
      "/remote/dir/folder/sub/b.txt",
      false,
      expect.any(Function)
    );
    // The file-by-file paste is recorded before its first file and cleared
    // once the whole folder landed, so a restart mid-way is reported (#3630).
    expect(vi.mocked(folderPasteBegin)).toHaveBeenCalledWith(
      "copy",
      expect.objectContaining({ sessionId: "ssh-src", path: "/remote/src/folder" }),
      expect.objectContaining({ sessionId: "ssh-1", path: "/remote/dir/folder" })
    );
    expect(vi.mocked(folderPasteEnd)).toHaveBeenCalledWith("paste-1");
    expect(vi.mocked(folderPasteBegin).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(sessionMkdir).mock.invocationCallOrder[0]
    );
  });

  it("keeps the folder-paste manifest when a file of the folder fails (#3630)", async () => {
    vi.mocked(sessionHasExecCapability).mockResolvedValue(true);
    vi.mocked(sessionSupportsRemoteCopy).mockResolvedValue(true);
    vi.mocked(sessionSupportsTransferQueue).mockResolvedValue(true);
    vi.mocked(sessionCopyRemote).mockRejectedValueOnce(new Error("connection lost"));
    vi.mocked(sessionListFiles).mockImplementation(async (_id, path) =>
      path === "/remote/src/folder" ? [fileEntry("a.txt", "/remote/src/folder/a.txt")] : []
    );

    const api = await mountHook("ssh-1");
    await act(async () => {
      useAppStore.getState().setFileClipboard({
        entries: [dirEntry("folder", "/remote/src/folder")],
        operation: "copy",
        sourceMode: "session",
        sourcePath: "/remote/src",
        terminalSessionId: "ssh-src",
      });
    });

    await act(async () => {
      await api.pasteEntry();
    });

    expect(vi.mocked(folderPasteBegin)).toHaveBeenCalledTimes(1);
    // Never cleared: the folder is incomplete and is reported after a restart.
    expect(vi.mocked(folderPasteEnd)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
  });

  it("recursively copies a same-session directory over a byte-based backend via read/write", async () => {
    vi.mocked(sessionHasExecCapability).mockRejectedValue(new Error("not sftp-backed"));
    vi.mocked(sessionSupportsRemoteCopy).mockResolvedValue(false);
    vi.mocked(sessionSupportsTransferQueue).mockResolvedValue(false);
    vi.mocked(sessionListFiles).mockImplementation(async (_id, path) => {
      if (path === "/remote/src/folder") return [fileEntry("a.txt", "/remote/src/folder/a.txt")];
      return [];
    });

    const api = await mountHook("docker-1");
    await act(async () => {
      useAppStore.getState().setFileClipboard({
        entries: [dirEntry("folder", "/remote/src/folder")],
        operation: "copy",
        sourceMode: "session",
        sourcePath: "/remote/src",
        terminalSessionId: "docker-1",
      });
    });

    await act(async () => {
      await api.pasteEntry();
    });

    // Byte backends have no server-side copy(); recurse via mkdir + read/write.
    expect(vi.mocked(sessionCopy)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionMkdir)).toHaveBeenCalledWith("docker-1", "/remote/dir/folder");
    expect(vi.mocked(sessionReadFile)).toHaveBeenCalledWith("docker-1", "/remote/src/folder/a.txt");
    expect(vi.mocked(sessionWriteFile)).toHaveBeenCalledWith(
      "docker-1",
      "/remote/dir/folder/a.txt",
      expect.any(Uint8Array),
      false
    );
  });

  it("recursively uploads a local directory, recreating the tree and uploading each file", async () => {
    vi.mocked(sessionHasExecCapability).mockResolvedValue(true);
    vi.mocked(sessionSupportsRemoteCopy).mockResolvedValue(true);
    vi.mocked(sessionSupportsTransferQueue).mockResolvedValue(true);
    vi.mocked(localListDir).mockImplementation(async (path) => {
      if (path === "/local/proj") return [fileEntry("x.txt", "/local/proj/x.txt")];
      return [];
    });

    const api = await mountHook("ssh-1");
    await act(async () => {
      useAppStore.getState().setFileClipboard({
        entries: [dirEntry("proj", "/local/proj")],
        operation: "copy",
        sourceMode: "local",
        sourcePath: "/local",
      });
    });

    await act(async () => {
      await api.pasteEntry();
    });

    expect(vi.mocked(sessionMkdir)).toHaveBeenCalledWith("ssh-1", "/remote/dir/proj");
    expect(vi.mocked(localListDir)).toHaveBeenCalledWith("/local/proj");
    // Queue-capable destination → each local file uploads via session_upload.
    expect(vi.mocked(sessionUpload)).toHaveBeenCalledWith(
      "ssh-1",
      "/local/proj/x.txt",
      "/remote/dir/proj/x.txt",
      false,
      expect.any(Function)
    );
  });
});

// #3913: the Upload / Download buttons and the OS-drop upload run through the
// shared pane transfer engine. These pin the user-visible contract on both
// transports — pending toast, terminal feedback, queue-row seed, cancel quiet
// path and the listing refresh — so the routing change cannot drift it.
describe("useSessionFileSystem — button + drop transfer contract (#3913)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const refreshSession = vi.fn(() => Promise.resolve());

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    vi.mocked(toast.progress).mockReturnValue("toast-1");
    vi.mocked(sessionHasExecCapability).mockRejectedValue(new Error("not sftp-backed"));
    vi.mocked(sessionSupportsRemoteCopy).mockResolvedValue(false);
    // The engine hands the queue its transfer id through the start callback.
    vi.mocked(sessionDownload).mockImplementation(async (_s, _r, _l, _o, onRegistered) => {
      onRegistered?.("t-down");
      return 7;
    });
    vi.mocked(sessionUpload).mockImplementation(async (_s, _l, _r, _o, onRegistered) => {
      onRegistered?.("t-up");
      return 7;
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  type SessionFs = ReturnType<typeof useSessionFileSystem>;

  async function mountHook(queueCapable: boolean): Promise<SessionFs> {
    vi.mocked(sessionSupportsTransferQueue).mockResolvedValue(queueCapable);
    useAppStore.setState({ sessionFileBrowserId: "sess-9", refreshSession });
    seedFileBrowsers({
      session: { path: "/remote/dir", entries: [], loading: false, error: null },
    });
    let api: SessionFs | undefined;
    function Harness() {
      api = useSessionFileSystem();
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    return api!;
  }

  async function pickForUpload(path: string | null) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    vi.mocked(open).mockResolvedValueOnce(path);
  }

  describe("queue-capable session", () => {
    it("download: no pending toast (the row shows it, #9403), seeded download row, no success toast of its own", async () => {
      await mountHook(true);
      await act(async () => {
        await downloadSessionEntryTo(
          { sessionId: "sess-9", queueCapable: true },
          REMOTE_FILE,
          "/local",
          { overwrite: true }
        );
      });
      expect(vi.mocked(sessionDownload)).toHaveBeenCalledWith(
        "sess-9",
        "/remote/dir/file.txt",
        "/local/file.txt",
        true,
        expect.any(Function)
      );
      expect(vi.mocked(toast.loading)).not.toHaveBeenCalled();
      expect(vi.mocked(dispatchTransferIntentBestEffort)).toHaveBeenCalledWith("transfer.seed", {
        seed: {
          id: "t-down",
          sessionId: "sess-9",
          direction: "download",
          name: "file.txt",
          path: "/remote/dir/file.txt",
          localPath: "/local/file.txt",
        },
      });
      expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
      expect(vi.mocked(toast.failure)).not.toHaveBeenCalled();
    });

    it("download: an early failure raises the error toast", async () => {
      vi.mocked(sessionDownload).mockRejectedValueOnce(new Error("no such file"));
      await mountHook(true);
      await act(async () => {
        await downloadSessionEntryTo(
          { sessionId: "sess-9", queueCapable: true },
          REMOTE_FILE,
          "/local",
          { overwrite: true }
        );
      });
      expect(vi.mocked(toast.failure)).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Couldn't download \u201cfile.txt\u201d",
          reason: expect.objectContaining({ message: "no such file" }),
        })
      );
    });

    it("download: a cancelled transfer stays quiet", async () => {
      const { TransferTerminalError } = await import("@/services/api");
      vi.mocked(sessionDownload).mockRejectedValueOnce(
        new TransferTerminalError("cancelled", "cancelled")
      );
      await mountHook(true);
      await act(async () => {
        await downloadSessionEntryTo(
          { sessionId: "sess-9", queueCapable: true },
          REMOTE_FILE,
          "/local",
          { overwrite: true }
        );
      });
      expect(vi.mocked(toast.failure)).not.toHaveBeenCalled();
      expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    });

    it("upload button: seeded upload row, no pending toast (#9403), then refreshes the listing", async () => {
      await pickForUpload("/local/data.csv");
      const api = await mountHook(true);
      await act(async () => {
        await api.uploadFile();
      });
      expect(vi.mocked(sessionUpload)).toHaveBeenCalledWith(
        "sess-9",
        "/local/data.csv",
        "/remote/dir/data.csv",
        false,
        expect.any(Function)
      );
      expect(vi.mocked(toast.loading)).not.toHaveBeenCalled();
      expect(vi.mocked(dispatchTransferIntentBestEffort)).toHaveBeenCalledWith("transfer.seed", {
        seed: {
          id: "t-up",
          sessionId: "sess-9",
          direction: "upload",
          name: "data.csv",
          path: "/remote/dir/data.csv",
        },
      });
      expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
      expect(refreshSession).toHaveBeenCalledTimes(1);
    });

    it("upload button: names a Windows-picked file by its basename", async () => {
      await pickForUpload("C:\\Users\\me\\data.csv");
      const api = await mountHook(true);
      await act(async () => {
        await api.uploadFile();
      });
      expect(vi.mocked(sessionUpload)).toHaveBeenCalledWith(
        "sess-9",
        "C:\\Users\\me\\data.csv",
        "/remote/dir/data.csv",
        false,
        expect.any(Function)
      );
      expect(vi.mocked(toast.loading)).not.toHaveBeenCalled();
    });

    it("upload button: a failure raises the error toast and does not refresh", async () => {
      await pickForUpload("/local/data.csv");
      vi.mocked(sessionUpload).mockRejectedValueOnce(new Error("disk full"));
      const api = await mountHook(true);
      await act(async () => {
        await api.uploadFile();
      });
      expect(vi.mocked(toast.failure)).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Couldn't upload \u201cdata.csv\u201d",
          reason: expect.objectContaining({ message: "disk full" }),
        })
      );
      expect(refreshSession).not.toHaveBeenCalled();
    });

    it("upload button: a cancelled picker does nothing", async () => {
      await pickForUpload(null);
      const api = await mountHook(true);
      await act(async () => {
        await api.uploadFile();
      });
      expect(vi.mocked(sessionUpload)).not.toHaveBeenCalled();
      expect(vi.mocked(toast.loading)).not.toHaveBeenCalled();
    });

    it("OS drop: uploads into the current folder with a seeded row and refreshes", async () => {
      const api = await mountHook(true);
      await act(async () => {
        await api.uploadFileFromPath("C:\\Users\\me\\report.pdf");
      });
      expect(vi.mocked(sessionUpload)).toHaveBeenCalledWith(
        "sess-9",
        "C:\\Users\\me\\report.pdf",
        "/remote/dir/report.pdf",
        false,
        expect.any(Function)
      );
      expect(vi.mocked(toast.loading)).not.toHaveBeenCalled();
      expect(refreshSession).toHaveBeenCalledTimes(1);
    });
  });

  describe("byte-based session", () => {
    it("download: writes the bytes locally with its own success toast", async () => {
      await mountHook(false);
      await act(async () => {
        await downloadSessionEntryTo(
          { sessionId: "sess-9", queueCapable: false },
          REMOTE_FILE,
          "/local",
          { overwrite: true }
        );
      });
      expect(vi.mocked(sessionDownloadToLocalFile)).toHaveBeenCalledWith(
        "sess-9",
        "/remote/dir/file.txt",
        "/local/file.txt",
        true
      );
      expect(vi.mocked(toast.progress)).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Downloading file.txt…" })
      );
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith("Downloaded file.txt", {
        id: "toast-1",
      });
      expect(vi.mocked(dispatchTransferIntentBestEffort)).not.toHaveBeenCalled();
    });

    it("download: a failure names the file in the error toast", async () => {
      vi.mocked(sessionDownloadToLocalFile).mockRejectedValueOnce(new Error("permission denied"));
      await mountHook(false);
      await act(async () => {
        await downloadSessionEntryTo(
          { sessionId: "sess-9", queueCapable: false },
          REMOTE_FILE,
          "/local",
          { overwrite: true }
        );
      });
      expect(vi.mocked(toast.failure)).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Couldn't download \u201cfile.txt\u201d",
          reason: expect.objectContaining({ message: "permission denied" }),
          id: "toast-1",
        })
      );
    });

    it("upload button: writes the bytes with its own success toast and refreshes", async () => {
      await pickForUpload("/local/data.csv");
      const api = await mountHook(false);
      await act(async () => {
        await api.uploadFile();
      });
      expect(vi.mocked(sessionUploadLocalFile)).toHaveBeenCalledWith(
        "sess-9",
        "/local/data.csv",
        "/remote/dir/data.csv",
        false
      );
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith("Uploaded data.csv", {
        id: "toast-1",
      });
      expect(refreshSession).toHaveBeenCalledTimes(1);
    });

    it("upload button: Retry on the failure uploads again and then refreshes (#7098)", async () => {
      await pickForUpload("/local/data.csv");
      vi.mocked(sessionUploadLocalFile).mockRejectedValueOnce(new Error("read-only"));
      const api = await mountHook(false);
      await act(async () => {
        await api.uploadFile();
      });
      expect(refreshSession).not.toHaveBeenCalled();
      const { retry } = vi.mocked(toast.failure).mock.calls[0][0];
      await act(async () => {
        retry?.();
      });
      await vi.waitFor(() => expect(refreshSession).toHaveBeenCalledTimes(1));
      expect(vi.mocked(sessionUploadLocalFile)).toHaveBeenCalledTimes(2);
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith("Uploaded data.csv", {
        id: "toast-1",
      });
    });

    it("upload button: a failure names the file and does not refresh", async () => {
      await pickForUpload("/local/data.csv");
      vi.mocked(sessionUploadLocalFile).mockRejectedValueOnce(new Error("read-only"));
      const api = await mountHook(false);
      await act(async () => {
        await api.uploadFile();
      });
      expect(vi.mocked(toast.failure)).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Couldn't upload \u201cdata.csv\u201d",
          reason: expect.objectContaining({ message: "read-only" }),
          id: "toast-1",
        })
      );
      expect(refreshSession).not.toHaveBeenCalled();
    });

    it("OS drop: writes the bytes into the current folder and refreshes", async () => {
      const api = await mountHook(false);
      await act(async () => {
        await api.uploadFileFromPath("/local/data.csv");
      });
      expect(vi.mocked(sessionUploadLocalFile)).toHaveBeenCalledWith(
        "sess-9",
        "/local/data.csv",
        "/remote/dir/data.csv",
        false
      );
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith("Uploaded data.csv", {
        id: "toast-1",
      });
      expect(refreshSession).toHaveBeenCalledTimes(1);
    });
  });
});

// #3944: a Download that includes a folder must never start a single-file
// `session_download` on the folder path. The folder is copied recursively
// through the shared engine into the target folder the file browser picked
// (#8801), with the same pending / success / error feedback and queue rows as
// a file.
describe("useSessionFileSystem — downloading a folder into a picked folder (#3944, #8801)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const refreshSession = vi.fn(() => Promise.resolve());
  const sub: FileEntry = {
    name: "sub",
    path: "/remote/dir/sub",
    isDirectory: true,
    size: 0,
    modified: "",
    permissions: null,
    writable: null,
  };
  const child: FileEntry = {
    name: "notes.txt",
    path: "/remote/dir/sub/notes.txt",
    isDirectory: false,
    size: 3,
    modified: "",
    permissions: null,
    writable: null,
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    vi.mocked(toast.progress).mockReturnValue("toast-1");
    vi.mocked(sessionHasExecCapability).mockRejectedValue(new Error("not sftp-backed"));
    vi.mocked(sessionSupportsRemoteCopy).mockResolvedValue(false);
    vi.mocked(sessionListFiles).mockImplementation(async (_s, path) =>
      path === "/remote/dir/sub" ? [child] : []
    );
    vi.mocked(sessionDownload).mockImplementation(async (_s, _r, _l, _o, onRegistered) => {
      onRegistered?.("t-down");
      return 3;
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  type SessionFs = ReturnType<typeof useSessionFileSystem>;

  async function mountHook(queueCapable: boolean): Promise<SessionFs> {
    vi.mocked(sessionSupportsTransferQueue).mockResolvedValue(queueCapable);
    useAppStore.setState({ sessionFileBrowserId: "sess-9", refreshSession });
    seedFileBrowsers({
      session: { path: "/remote/dir", entries: [], loading: false, error: null },
    });
    let api: SessionFs | undefined;
    function Harness() {
      api = useSessionFileSystem();
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    return api!;
  }

  it("queue-capable: copies the folder tree into the picked folder with seeded rows", async () => {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const { localMkdir } = await import("@/services/api");
    const api = await mountHook(true);
    await act(async () => {
      await api.downloadEntryTo(sub, "/local/target");
    });

    // Never a Save-as for a file.
    expect(vi.mocked(save)).not.toHaveBeenCalled();
    // Never a single-file download of the folder path itself.
    expect(vi.mocked(sessionDownload)).not.toHaveBeenCalledWith(
      "sess-9",
      "/remote/dir/sub",
      expect.anything(),
      expect.anything()
    );
    expect(vi.mocked(localMkdir)).toHaveBeenCalledWith("/local/target/sub");
    expect(vi.mocked(sessionDownload)).toHaveBeenCalledWith(
      "sess-9",
      "/remote/dir/sub/notes.txt",
      "/local/target/sub/notes.txt",
      false,
      expect.any(Function)
    );
    expect(vi.mocked(dispatchTransferIntentBestEffort)).toHaveBeenCalledWith("transfer.seed", {
      seed: {
        id: "t-down",
        sessionId: "sess-9",
        direction: "download",
        name: "notes.txt",
        path: "/remote/dir/sub/notes.txt",
        localPath: "/local/target/sub/notes.txt",
        // One folder copy, one group (#9133), whose planned totals the
        // first file already carries (#9215).
        group: {
          id: expect.any(String),
          name: "sub",
          destination: "/local/target/sub",
          totalFiles: 1,
          totalBytes: 3,
        },
      },
    });
    // The files' Transfers rows show the progress (#9403); the queued legs'
    // event path owns the success toast.
    expect(vi.mocked(toast.loading)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.failure)).not.toHaveBeenCalled();
  });

  it("byte-based: writes every file of the folder locally with its own success toast", async () => {
    const api = await mountHook(false);
    await act(async () => {
      await api.downloadEntryTo(sub, "/local/target");
    });
    expect(vi.mocked(sessionDownloadToLocalFile)).not.toHaveBeenCalledWith(
      "sess-9",
      "/remote/dir/sub",
      expect.anything()
    );
    expect(vi.mocked(sessionDownloadToLocalFile)).toHaveBeenCalledWith(
      "sess-9",
      "/remote/dir/sub/notes.txt",
      "/local/target/sub/notes.txt",
      false
    );
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith("Downloaded sub", { id: "toast-1" });
  });

  it("a failure inside the folder names the folder in the error toast", async () => {
    vi.mocked(sessionListFiles).mockRejectedValueOnce(new Error("permission denied"));
    const api = await mountHook(false);
    await act(async () => {
      await api.downloadEntryTo(sub, "/local/target");
    });
    expect(vi.mocked(toast.failure)).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Couldn't download \u201csub\u201d",
        reason: expect.objectContaining({ message: "permission denied" }),
        id: "toast-1",
      })
    );
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
  });

  it("records the folder download in the interrupted-paste manifest (#3983)", async () => {
    const { localMkdir, folderPasteLinkTransfer } = await import("@/services/api");
    const api = await mountHook(true);
    await act(async () => {
      await api.downloadEntryTo(sub, "/local/target");
    });

    // Recorded like a session → local paste (#3912): a local destination has
    // no session and no connection, so an interrupted download is listed and
    // retried after a restart.
    expect(vi.mocked(folderPasteBegin)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(folderPasteBegin)).toHaveBeenCalledWith(
      "copy",
      expect.objectContaining({ sessionId: "sess-9", path: "/remote/dir/sub" }),
      expect.objectContaining({ sessionId: null, connectionId: null, path: "/local/target/sub" })
    );
    // Each queued download is linked to the manifest (#3643).
    expect(vi.mocked(folderPasteLinkTransfer)).toHaveBeenCalledWith("paste-1", "t-down");
    // Begin before the first file, end only after the folder landed.
    const begin = vi.mocked(folderPasteBegin).mock.invocationCallOrder[0];
    const end = vi.mocked(folderPasteEnd).mock.invocationCallOrder[0];
    expect(begin).toBeLessThan(vi.mocked(localMkdir).mock.invocationCallOrder[0]);
    expect(vi.mocked(sessionDownload).mock.invocationCallOrder[0]).toBeLessThan(end);
    expect(vi.mocked(folderPasteEnd)).toHaveBeenCalledWith("paste-1");
  });

  it("downloads a file into the picked folder, never over an existing one (#8801)", async () => {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const api = await mountHook(true);
    await act(async () => {
      await api.downloadEntryTo(child, "/local/target");
    });
    expect(vi.mocked(save)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionDownload)).toHaveBeenCalledWith(
      "sess-9",
      "/remote/dir/sub/notes.txt",
      "/local/target/notes.txt",
      false,
      expect.any(Function)
    );
  });

  it("seeds a download of a multi-file batch under the batch's group (#9402)", async () => {
    const group = { id: "batch-1", name: "2 files", destination: "/local/target" };
    vi.mocked(sessionDownload).mockImplementationOnce(async (_s, _r, _l, _o, onRegistered) => {
      onRegistered?.("t-down");
      return 0;
    });
    const api = await mountHook(true);
    await act(async () => {
      await api.downloadEntryTo(child, "/local/target", { group });
    });
    expect(vi.mocked(dispatchTransferIntentBestEffort)).toHaveBeenCalledWith(
      "transfer.seed",
      expect.objectContaining({ seed: expect.objectContaining({ id: "t-down", group }) })
    );
  });

  it("writes a Keep both name, and replaces only once confirmed (#8801)", async () => {
    const api = await mountHook(true);
    await act(async () => {
      await api.downloadEntryTo(child, "/local/target", {
        destName: "notes (1).txt",
        overwrite: true,
      });
    });
    expect(vi.mocked(sessionDownload)).toHaveBeenCalledWith(
      "sess-9",
      "/remote/dir/sub/notes.txt",
      "/local/target/notes (1).txt",
      true,
      expect.any(Function)
    );
  });

  it("hands an already-exists refusal back to the caller's prompt (#8801)", async () => {
    vi.mocked(sessionDownload).mockRejectedValueOnce(
      new Error("/local/target/notes.txt already exists; it was not replaced")
    );
    const api = await mountHook(true);
    let refusal: unknown = null;
    await act(async () => {
      await api.downloadEntryTo(child, "/local/target").catch((err: unknown) => {
        refusal = err;
      });
    });
    expect(String(refusal)).toMatch(/already exists/);
    expect(vi.mocked(toast.failure)).not.toHaveBeenCalled();
  });

  it("keeps the manifest of a folder download whose file fails (#3983)", async () => {
    vi.mocked(sessionDownload).mockRejectedValueOnce(new Error("connection lost"));
    const api = await mountHook(true);
    await act(async () => {
      await api.downloadEntryTo(sub, "/local/target");
    });
    expect(vi.mocked(folderPasteBegin)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(folderPasteEnd)).not.toHaveBeenCalled();
  });
});

describe("useSessionFileSystem — dropping a local folder (#3966)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const refreshSession = vi.fn(() => Promise.resolve());
  const folder: FileEntry = {
    name: "photos",
    path: "/local/photos",
    isDirectory: true,
    size: 0,
    modified: "",
    permissions: null,
    writable: null,
  };
  const child: FileEntry = {
    name: "a.jpg",
    path: "/local/photos/a.jpg",
    isDirectory: false,
    size: 3,
    modified: "",
    permissions: null,
    writable: null,
  };

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    const { localStat, localListDir } = await import("@/services/api");
    vi.mocked(localStat).mockImplementation(async (path) =>
      path === folder.path ? folder : { ...child, path, name: path.split("/").pop() ?? path }
    );
    vi.mocked(localListDir).mockImplementation(async (path) =>
      path === folder.path ? [child] : []
    );
    vi.mocked(toast.progress).mockReturnValue("toast-1");
    vi.mocked(sessionHasExecCapability).mockRejectedValue(new Error("not sftp-backed"));
    vi.mocked(sessionSupportsRemoteCopy).mockResolvedValue(false);
    vi.mocked(sessionUpload).mockImplementation(async (_s, _l, _r, _o, onRegistered) => {
      onRegistered?.("t-up");
      return 3;
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  type SessionFs = ReturnType<typeof useSessionFileSystem>;

  async function mountHook(queueCapable: boolean): Promise<SessionFs> {
    vi.mocked(sessionSupportsTransferQueue).mockResolvedValue(queueCapable);
    useAppStore.setState({ sessionFileBrowserId: "sess-7", refreshSession });
    seedFileBrowsers({
      session: { path: "/remote/dir", entries: [], loading: false, error: null },
    });
    let api: SessionFs | undefined;
    function Harness() {
      api = useSessionFileSystem();
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    return api!;
  }

  it("queue-capable: uploads the folder tree into the current folder with seeded rows", async () => {
    const api = await mountHook(true);
    await act(async () => {
      await api.uploadFileFromPath("/local/photos");
    });

    // Never a single-file upload of the folder path itself.
    expect(vi.mocked(sessionUpload)).not.toHaveBeenCalledWith(
      "sess-7",
      "/local/photos",
      expect.anything(),
      expect.anything()
    );
    expect(vi.mocked(sessionMkdir)).toHaveBeenCalledWith("sess-7", "/remote/dir/photos");
    expect(vi.mocked(sessionUpload)).toHaveBeenCalledWith(
      "sess-7",
      "/local/photos/a.jpg",
      "/remote/dir/photos/a.jpg",
      false,
      expect.any(Function)
    );
    expect(vi.mocked(dispatchTransferIntentBestEffort)).toHaveBeenCalledWith("transfer.seed", {
      seed: {
        id: "t-up",
        sessionId: "sess-7",
        direction: "upload",
        name: "a.jpg",
        path: "/remote/dir/photos/a.jpg",
        // One folder copy, one group (#9133), whose planned totals the
        // first file already carries (#9215).
        group: {
          id: expect.any(String),
          name: "photos",
          destination: "/remote/dir/photos",
          totalFiles: 1,
          totalBytes: 3,
        },
      },
    });
    // The files' Transfers rows show the progress (#9403); the queued legs'
    // event path owns the success toast.
    expect(vi.mocked(toast.loading)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.failure)).not.toHaveBeenCalled();
    expect(refreshSession).toHaveBeenCalled();
  });

  it("byte-based: writes every file of the folder remotely with its own success toast", async () => {
    const api = await mountHook(false);
    await act(async () => {
      await api.uploadFileFromPath("/local/photos");
    });
    expect(vi.mocked(sessionUploadLocalFile)).not.toHaveBeenCalledWith(
      "sess-7",
      "/local/photos",
      expect.anything()
    );
    expect(vi.mocked(sessionMkdir)).toHaveBeenCalledWith("sess-7", "/remote/dir/photos");
    expect(vi.mocked(sessionUploadLocalFile)).toHaveBeenCalledWith(
      "sess-7",
      "/local/photos/a.jpg",
      "/remote/dir/photos/a.jpg",
      false
    );
    expect(vi.mocked(sessionUpload)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith("Uploaded photos", { id: "toast-1" });
    expect(refreshSession).toHaveBeenCalled();
  });

  it("a failure inside the folder names the folder in the error toast", async () => {
    const { localListDir } = await import("@/services/api");
    vi.mocked(localListDir).mockRejectedValueOnce(new Error("permission denied"));
    const api = await mountHook(false);
    await act(async () => {
      await api.uploadFileFromPath("/local/photos");
    });
    expect(vi.mocked(toast.failure)).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Couldn't upload \u201cphotos\u201d",
        reason: expect.objectContaining({ message: "permission denied" }),
        id: "toast-1",
      })
    );
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    expect(vi.mocked(sessionUploadLocalFile)).not.toHaveBeenCalled();
  });

  it("a dropped file still takes the single-file upload", async () => {
    const api = await mountHook(true);
    await act(async () => {
      await api.uploadFileFromPath("/local/data.csv");
    });
    expect(vi.mocked(sessionUpload)).toHaveBeenCalledWith(
      "sess-7",
      "/local/data.csv",
      "/remote/dir/data.csv",
      false,
      expect.any(Function)
    );
    expect(vi.mocked(sessionMkdir)).not.toHaveBeenCalled();
  });

  it("records the dropped-folder upload in the interrupted-paste manifest (#3983)", async () => {
    const { folderPasteLinkTransfer } = await import("@/services/api");
    const api = await mountHook(true);
    await act(async () => {
      await api.uploadFileFromPath("/local/photos");
    });

    // Recorded like a local → session paste (#3630): an interrupted upload is
    // listed and retried after a restart.
    expect(vi.mocked(folderPasteBegin)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(folderPasteBegin)).toHaveBeenCalledWith(
      "copy",
      expect.objectContaining({ sessionId: null, connectionId: null, path: "/local/photos" }),
      expect.objectContaining({ sessionId: "sess-7", path: "/remote/dir/photos" })
    );
    // Each queued upload is linked to the manifest (#3643).
    expect(vi.mocked(folderPasteLinkTransfer)).toHaveBeenCalledWith("paste-1", "t-up");
    // Begin before the first file, end only after the folder landed.
    const begin = vi.mocked(folderPasteBegin).mock.invocationCallOrder[0];
    const end = vi.mocked(folderPasteEnd).mock.invocationCallOrder[0];
    expect(begin).toBeLessThan(vi.mocked(sessionMkdir).mock.invocationCallOrder[0]);
    expect(vi.mocked(sessionUpload).mock.invocationCallOrder[0]).toBeLessThan(end);
    expect(vi.mocked(folderPasteEnd)).toHaveBeenCalledWith("paste-1");
  });

  it("keeps the manifest of a dropped-folder upload whose file fails (#3983)", async () => {
    vi.mocked(sessionUpload).mockRejectedValueOnce(new Error("connection lost"));
    const api = await mountHook(true);
    await act(async () => {
      await api.uploadFileFromPath("/local/photos");
    });
    expect(vi.mocked(folderPasteBegin)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(folderPasteEnd)).not.toHaveBeenCalled();
  });

  it("a dropped file records no manifest (#3983)", async () => {
    const api = await mountHook(true);
    await act(async () => {
      await api.uploadFileFromPath("/local/data.csv");
    });
    expect(vi.mocked(folderPasteBegin)).not.toHaveBeenCalled();
  });

  it("a failed stat falls back to the single-file upload (the backend guard refuses a folder)", async () => {
    const { localStat } = await import("@/services/api");
    vi.mocked(localStat).mockRejectedValueOnce(new Error("stat failed"));
    const api = await mountHook(true);
    await act(async () => {
      await api.uploadFileFromPath("/local/data.csv");
    });
    expect(vi.mocked(sessionUpload)).toHaveBeenCalledWith(
      "sess-7",
      "/local/data.csv",
      "/remote/dir/data.csv",
      false,
      expect.any(Function)
    );
  });
});

// Attribute-op gating (#4353): chmod / chown / symlink follow the per-session
// `session_file_capabilities` probe, not `sftpCapable` — so an agent-hosted SSH
// or local session (not SFTP-backed on the desktop) still offers them.
import { sessionFileCapabilities } from "@/services/api";

describe("useSessionFileSystem — attribute-op capabilities", () => {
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

  type SessionFs = ReturnType<typeof useSessionFileSystem>;

  async function mountHook(sessionId: string | null = "agent-ssh-1"): Promise<() => SessionFs> {
    useAppStore.setState({ sessionFileBrowserId: sessionId });
    let api: SessionFs | undefined;
    function Harness() {
      api = useSessionFileSystem();
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    await act(async () => {
      await Promise.resolve();
    });
    return () => api!;
  }

  const ALL = { permissions: true, owner: true, symlink: true };

  it("offers chmod / chown / symlink for an agent-hosted session that is not SFTP-backed", async () => {
    // Agent-hosted SSH: the SFTP probe rejects (RemoteProxy), yet the
    // capability probe reports all three.
    vi.mocked(sessionHasExecCapability).mockRejectedValue(new Error("not sftp-backed"));
    vi.mocked(sessionFileCapabilities).mockResolvedValue(ALL);
    const api = await mountHook("agent-ssh-1");
    expect(vi.mocked(sessionFileCapabilities)).toHaveBeenCalledWith("agent-ssh-1");
    expect(api().supportsPermissions).toBe(true);
    expect(api().supportsOwner).toBe(true);
    expect(api().supportsSymlink).toBe(true);
  });

  it("hides them for a session whose backend does not support them (Docker / FTP / WSL)", async () => {
    vi.mocked(sessionHasExecCapability).mockRejectedValue(new Error("not sftp-backed"));
    vi.mocked(sessionFileCapabilities).mockResolvedValue({
      permissions: false,
      owner: false,
      symlink: false,
    });
    const api = await mountHook("docker-1");
    expect(api().supportsPermissions).toBe(false);
    expect(api().supportsOwner).toBe(false);
    expect(api().supportsSymlink).toBe(false);
  });

  it("follows each flag independently", async () => {
    vi.mocked(sessionFileCapabilities).mockResolvedValue({
      permissions: true,
      owner: false,
      symlink: true,
    });
    const api = await mountHook("mixed-1");
    expect(api().supportsPermissions).toBe(true);
    expect(api().supportsOwner).toBe(false);
    expect(api().supportsSymlink).toBe(true);
  });

  it("hides them when the capability probe fails, even for an SFTP-backed session", async () => {
    vi.mocked(sessionHasExecCapability).mockResolvedValue(true);
    vi.mocked(sessionFileCapabilities).mockRejectedValue(new Error("session gone"));
    const api = await mountHook("ssh-1");
    expect(api().supportsPermissions).toBe(false);
    expect(api().supportsOwner).toBe(false);
    expect(api().supportsSymlink).toBe(false);
  });

  it("offers nothing when the capability probe answers no value", async () => {
    vi.mocked(sessionFileCapabilities).mockResolvedValue(
      undefined as unknown as Awaited<ReturnType<typeof sessionFileCapabilities>>
    );
    const api = await mountHook("old-1");
    expect(api().supportsPermissions).toBe(false);
    expect(api().supportsSymlink).toBe(false);
  });

  it("does not probe without a session", async () => {
    const api = await mountHook(null);
    expect(vi.mocked(sessionFileCapabilities)).not.toHaveBeenCalled();
    expect(api().supportsPermissions).toBe(false);
  });
});

/**
 * Drag-out of file-browser rows to the OS file manager (#3457): the native drag
 * command is mocked, so these cover the decision + staging logic — local paths
 * go straight to the native drag, SFTP/FTP files and folders are staged through
 * the transfer queue first, Docker/agent rows are staged by the backend (#3491),
 * the staged copies are reused, and failures are cleaned up.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ToastFailure, ToastProgress } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { FileEntry } from "@/types/connection";
import type { DragOutControl } from "@/components/Sidebar/FileBrowserDndProvider";
import { flushAsync } from "@/test/flushAsync";
import { isOwnDragOut, resetDragOutTracking, stagedDragOutCache } from "@/utils/fileDragOut";
import { useFileDragOut } from "./useFileDragOut";
import { onFrontendLog } from "@/utils/frontendLog";
import type { LogEntry } from "@/types/terminal";
import type { DragOutSource } from "@/utils/fileDragOut";

const api = vi.hoisted(() => ({
  dragOutCreateStaging: vi.fn(),
  dragOutDiscardStaging: vi.fn(),
  dragOutStart: vi.fn(),
  dragOutStageSession: vi.fn(),
  sessionDownload: vi.fn(),
  sessionListFiles: vi.fn(),
  transferCancel: vi.fn(),
}));

vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return { ...actual, ...api };
});

const seed = vi.hoisted(() => vi.fn());
vi.mock("./transferFeedback", async () => {
  const actual = await vi.importActual<typeof import("./transferFeedback")>("./transferFeedback");
  return { ...actual, seedTransferQueueRow: seed };
});

const toasts = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  failure(f: ToastFailure) {
    return failureTo(this.error, f);
  },
  info: vi.fn(),
  loading: vi.fn(() => "toast-id"),
  progress: vi.fn((_spec: ToastProgress) => "toast-id"),
  dismiss: vi.fn(),
}));
vi.mock("@/components/ui/Toast", async () => {
  const actual =
    await vi.importActual<typeof import("@/components/ui/Toast")>("@/components/ui/Toast");
  return { ...actual, toast: toasts };
});

function entry(path: string, overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    name: path.split("/").pop() ?? path,
    path,
    isDirectory: false,
    size: 42,
    modified: "2026-09-01T00:00:00Z",
    permissions: null,
    writable: null,
    ...overrides,
  };
}

function control(stillDragging = true): DragOutControl & {
  cancelInAppDrag: ReturnType<typeof vi.fn<() => void>>;
} {
  return { isStillDragging: vi.fn(() => stillDragging), cancelInAppDrag: vi.fn<() => void>() };
}

type Handler = ReturnType<typeof useFileDragOut>;
const roots: Root[] = [];

/** Mount the hook in a throwaway component and return its drag-out handler. */
function mountDragOut(source: DragOutSource): Handler {
  let handler: Handler | undefined;
  function Harness() {
    handler = useFileDragOut(source);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  roots.push(root);
  act(() => root.render(createElement(Harness)));
  if (!handler) throw new Error("hook did not render");
  return handler;
}

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
});

const SFTP = { mode: "session", sessionId: "sess-1", transferQueueCapable: true } as const;

beforeEach(() => {
  vi.clearAllMocks();
  resetDragOutTracking();
  stagedDragOutCache.takeAll();
  api.dragOutStart.mockResolvedValue("dropped");
  api.dragOutDiscardStaging.mockResolvedValue(undefined);
  api.dragOutCreateStaging.mockImplementation(async (entries: { segments: string[] }[]) => ({
    dir: "/cache/drag-out/1",
    paths: entries.map((e) => `/cache/drag-out/1/${e.segments.join("/")}`),
  }));
  api.dragOutStageSession.mockImplementation(async (_s: string, rows: { name: string }[]) => ({
    dir: "/cache/drag-out/2",
    paths: rows.map((r) => `/cache/drag-out/2/${r.name}`),
  }));
  api.sessionListFiles.mockResolvedValue([]);
  api.transferCancel.mockResolvedValue(true);
  api.sessionDownload.mockImplementation(
    async (
      _s: string,
      _r: string,
      _l: string,
      _overwrite: boolean,
      onRegistered?: (id: string) => void
    ) => {
      onRegistered?.("t-1");
      return 42;
    }
  );
});

describe("useFileDragOut — local pane", () => {
  it("starts the native drag with the real paths and ends the in-app drag", async () => {
    const dragOut = mountDragOut({ mode: "local" });
    const ctl = control();
    let ownDuringDrag = false;
    api.dragOutStart.mockImplementation(async (paths: string[]) => {
      ownDuringDrag = isOwnDragOut(paths);
      return "dropped";
    });

    dragOut([entry("/home/u/a.txt"), entry("/home/u/dir", { isDirectory: true })], ctl);
    await flushAsync();

    expect(ctl.cancelInAppDrag).toHaveBeenCalledTimes(1);
    expect(api.dragOutStart).toHaveBeenCalledWith(["/home/u/a.txt", "/home/u/dir"]);
    expect(ownDuringDrag).toBe(true);
    expect(api.sessionDownload).not.toHaveBeenCalled();
    expect(api.dragOutCreateStaging).not.toHaveBeenCalled();
  });

  it("reports a native drag failure", async () => {
    api.dragOutStart.mockRejectedValue(new Error("no window"));
    const dragOut = mountDragOut({ mode: "local" });
    dragOut([entry("/a")], control());
    await flushAsync();
    expect(toasts.error).toHaveBeenCalledWith(expect.stringContaining("no window"));
  });
});

describe("useFileDragOut — remote (SFTP / FTP) pane", () => {
  it("stages through the transfer queue, then drags the local copies while still held", async () => {
    const dragOut = mountDragOut(SFTP);
    const ctl = control(true);
    dragOut([entry("/srv/a.txt"), entry("/srv/b.txt")], ctl);
    await flushAsync();

    expect(api.dragOutCreateStaging).toHaveBeenCalledWith([
      { segments: ["a.txt"], isDirectory: false },
      { segments: ["b.txt"], isDirectory: false },
    ]);
    expect(api.sessionDownload).toHaveBeenCalledWith(
      "sess-1",
      "/srv/a.txt",
      "/cache/drag-out/1/a.txt",
      true,
      expect.any(Function)
    );
    expect(api.sessionDownload).toHaveBeenCalledWith(
      "sess-1",
      "/srv/b.txt",
      "/cache/drag-out/1/b.txt",
      true,
      expect.any(Function)
    );
    // Each staging download is a tracked Transfer Queue row (progress/cancel).
    expect(seed).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "sess-1",
        direction: "download",
        remotePath: "/srv/a.txt",
      })
    );
    expect(ctl.cancelInAppDrag).toHaveBeenCalled();
    expect(api.dragOutStart).toHaveBeenCalledWith([
      "/cache/drag-out/1/a.txt",
      "/cache/drag-out/1/b.txt",
    ]);
  });

  it("shows the staging in the progress toast with Hide and Stop (#9518)", async () => {
    const dragOut = mountDragOut(SFTP);
    dragOut([entry("/srv/a.txt")], control(true));
    await flushAsync();
    expect(toasts.progress).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Preparing “a.txt” to drag out…",
        onStop: expect.any(Function),
      })
    );
    expect(toasts.loading).not.toHaveBeenCalled();
  });

  it("Stop cancels the queued downloads, starts no more and drags nothing (#9518)", async () => {
    const finish: (() => void)[] = [];
    api.sessionDownload.mockImplementation(
      (
        _s: string,
        remotePath: string,
        _l: string,
        _overwrite: boolean,
        onRegistered?: (id: string) => void
      ) => {
        onRegistered?.(`t-${remotePath}`);
        return new Promise<number>((resolve) => finish.push(() => resolve(42)));
      }
    );
    const dragOut = mountDragOut(SFTP);
    const files = Array.from({ length: 6 }, (_, i) => entry(`/srv/f${i}`));
    dragOut(files, control(true));
    await flushAsync();
    // Four run at once; the other two wait for a free slot.
    expect(api.sessionDownload).toHaveBeenCalledTimes(4);

    act(() => toasts.progress.mock.calls[0][0].onStop?.());
    expect(api.transferCancel.mock.calls.map((c: unknown[]) => c[0])).toEqual([
      "t-/srv/f0",
      "t-/srv/f1",
      "t-/srv/f2",
      "t-/srv/f3",
    ]);
    // Even the ones that land after the Stop start nothing more.
    finish.forEach((done) => done());
    await flushAsync();

    expect(api.sessionDownload).toHaveBeenCalledTimes(4);
    expect(api.dragOutStart).not.toHaveBeenCalled();
    expect(api.dragOutDiscardStaging).toHaveBeenCalledWith("/cache/drag-out/1");
    expect(stagedDragOutCache.size).toBe(0);
    expect(toasts.error).not.toHaveBeenCalled();
    expect(toasts.info).not.toHaveBeenCalled();
    expect(toasts.success).not.toHaveBeenCalled();
    expect(toasts.dismiss).toHaveBeenCalledWith("toast-id");
  });

  it("says the files are ready when the pointer was released, then reuses the staged copy", async () => {
    const dragOut = mountDragOut(SFTP);
    const file = entry("/srv/a.txt");

    dragOut([file], control(false));
    await flushAsync();
    expect(api.dragOutStart).not.toHaveBeenCalled();
    expect(toasts.success).toHaveBeenCalledWith(expect.stringMatching(/ready.*drag.*again/i));

    const second = control(true);
    dragOut([file], second);
    await flushAsync();
    expect(api.sessionDownload).toHaveBeenCalledTimes(1);
    expect(second.cancelInAppDrag).toHaveBeenCalled();
    expect(api.dragOutStart).toHaveBeenCalledWith(["/cache/drag-out/1/a.txt"]);
  });

  it("downloads again when the remote file changed since staging", async () => {
    const dragOut = mountDragOut(SFTP);
    dragOut([entry("/srv/a.txt")], control(false));
    await flushAsync();
    dragOut([entry("/srv/a.txt", { size: 43 })], control(false));
    await flushAsync();
    expect(api.sessionDownload).toHaveBeenCalledTimes(2);
  });

  it("discards the staging dir and reports when a download fails", async () => {
    api.sessionDownload.mockRejectedValue(new Error("permission denied"));
    const dragOut = mountDragOut(SFTP);
    dragOut([entry("/srv/secret")], control(true));
    await flushAsync();

    expect(api.dragOutDiscardStaging).toHaveBeenCalledWith("/cache/drag-out/1");
    expect(toasts.error).toHaveBeenCalledWith(
      expect.stringContaining("permission denied"),
      expect.anything()
    );
    expect(api.dragOutStart).not.toHaveBeenCalled();
    expect(stagedDragOutCache.size).toBe(0);
  });

  it("logs an error when discarding the staging dir fails, so the leak is traceable (#4333)", async () => {
    api.sessionDownload.mockRejectedValue(new Error("permission denied"));
    api.dragOutDiscardStaging.mockRejectedValue(new Error("busy"));
    const logged: LogEntry[] = [];
    const unsubscribe = onFrontendLog((e) => logged.push(e));
    try {
      const dragOut = mountDragOut(SFTP);
      dragOut([entry("/srv/secret")], control(true));
      await flushAsync();
    } finally {
      unsubscribe();
    }

    const leak = logged.find((e) => e.message.includes("/cache/drag-out/1"));
    expect(leak?.level).toBe("ERROR");
    expect(leak?.message).toContain("busy");
  });

  it("stages a remote folder recursively through the queue and drags the staged folder", async () => {
    api.sessionListFiles.mockImplementation(async (_s: string, path: string) =>
      path === "/srv/logs"
        ? [entry("/srv/logs/a.log"), entry("/srv/logs/sub", { isDirectory: true })]
        : [entry("/srv/logs/sub/b.log")]
    );
    const dragOut = mountDragOut(SFTP);
    dragOut([entry("/srv/logs", { isDirectory: true })], control(true));
    await flushAsync();

    expect(api.dragOutCreateStaging).toHaveBeenCalledWith([
      { segments: ["logs"], isDirectory: true },
      { segments: ["logs", "a.log"], isDirectory: false },
      { segments: ["logs", "sub"], isDirectory: true },
      { segments: ["logs", "sub", "b.log"], isDirectory: false },
    ]);
    expect(api.sessionDownload).toHaveBeenCalledTimes(2);
    expect(api.sessionDownload).toHaveBeenCalledWith(
      "sess-1",
      "/srv/logs/sub/b.log",
      "/cache/drag-out/1/logs/sub/b.log",
      true,
      expect.any(Function)
    );
    expect(seed).toHaveBeenCalledWith(
      expect.objectContaining({ remotePath: "/srv/logs/a.log", direction: "download" })
    );
    expect(api.dragOutStart).toHaveBeenCalledWith(["/cache/drag-out/1/logs"]);
  });

  it("refuses a folder beyond the staging limits before downloading anything", async () => {
    api.sessionListFiles.mockResolvedValue([
      entry("/srv/big/huge.iso", { size: 5 * 1024 * 1024 * 1024 }),
    ]);
    const dragOut = mountDragOut(SFTP);
    dragOut([entry("/srv/big", { isDirectory: true })], control(true));
    await flushAsync();

    expect(toasts.info).toHaveBeenCalledWith(expect.stringMatching(/Download/), expect.anything());
    expect(api.dragOutCreateStaging).not.toHaveBeenCalled();
    expect(api.sessionDownload).not.toHaveBeenCalled();
    expect(api.dragOutStart).not.toHaveBeenCalled();
  });
});

describe("useFileDragOut — byte-based (Docker / agent) pane", () => {
  const DOCKER = { ...SFTP, transferQueueCapable: false } as const;

  it("has the backend stage the rows (files and folders) and drags the staged copies", async () => {
    const dragOut = mountDragOut(DOCKER);
    const rows = [entry("/app/a.txt"), entry("/app/conf", { isDirectory: true })];
    dragOut(rows, control(true));
    await flushAsync();

    expect(api.dragOutStageSession).toHaveBeenCalledWith("sess-1", [
      { path: "/app/a.txt", name: "a.txt", isDirectory: false },
      { path: "/app/conf", name: "conf", isDirectory: true },
    ]);
    // The backend stages it in one call, which cannot be stopped: Hide only (#9518).
    expect(toasts.progress).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Preparing 2 items to drag out…", onStop: undefined })
    );
    // Only remote paths/names cross IPC — the webview never picks a local path.
    expect(api.dragOutCreateStaging).not.toHaveBeenCalled();
    expect(api.sessionDownload).not.toHaveBeenCalled();
    expect(api.dragOutStart).toHaveBeenCalledWith([
      "/cache/drag-out/2/a.txt",
      "/cache/drag-out/2/conf",
    ]);
  });

  it("reuses a fresh backend staging on the next drag-out", async () => {
    const dragOut = mountDragOut(DOCKER);
    const file = entry("/app/a.txt");
    dragOut([file], control(false));
    await flushAsync();
    expect(toasts.success).toHaveBeenCalledWith(expect.stringMatching(/ready/i));
    dragOut([file], control(true));
    await flushAsync();
    expect(api.dragOutStageSession).toHaveBeenCalledTimes(1);
    expect(api.dragOutStart).toHaveBeenCalledWith(["/cache/drag-out/2/a.txt"]);
  });

  it("reports a backend staging failure", async () => {
    api.dragOutStageSession.mockRejectedValue(new Error("selection is larger than 1024 MiB"));
    const dragOut = mountDragOut(DOCKER);
    dragOut([entry("/app/huge")], control(true));
    await flushAsync();
    expect(toasts.error).toHaveBeenCalledWith(
      expect.stringContaining("1024 MiB"),
      expect.anything()
    );
    expect(api.dragOutStart).not.toHaveBeenCalled();
    expect(stagedDragOutCache.size).toBe(0);
  });
});

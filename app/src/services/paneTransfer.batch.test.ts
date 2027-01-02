/**
 * The transfer view's multi-item copy (#9134): a failure no longer ends the
 * copy in silence. It stops with the shared batch interruption, which names
 * what failed and what was not tried and offers Continue and Stop; the summary
 * counts what was copied, what failed and what was not tried. A folder is
 * recorded in the folder-paste manifest like a sidebar folder paste.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { FileEntry } from "@/types/connection";
import type { ToastFailure } from "@/components/ui";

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
  folderPasteBegin: vi.fn(async () => "paste-1"),
  folderPasteEnd: vi.fn(async () => undefined),
  folderPasteLinkTransfer: vi.fn(async () => undefined),
  TransferTerminalError: class TransferTerminalError extends Error {
    constructor(
      readonly phase: "cancelled" | "error" = "error",
      message = ""
    ) {
      super(message);
    }
  },
}));
vi.mock("@/services/api", () => api);
vi.mock("@/store/transfersBridge", () => ({ dispatchTransferIntentBestEffort: vi.fn() }));
vi.mock("@/store/layoutSelectors", () => ({
  getAllTabsAcrossGroupTrees: () => [
    { sessionId: "s1", connectionId: "conn-1", title: "web", contentType: "terminal" },
  ],
}));
vi.mock("@/utils/platform", () => ({ isWindows: () => false, isMac: () => false }));

const ui = vi.hoisted(() => ({
  toast: {
    loading: vi.fn(() => "loading-id"),
    progress: vi.fn(() => "loading-id"),
    dismiss: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    failure: vi.fn(),
  },
}));
vi.mock("@/components/ui", () => ui);

import { copyBetweenPanes } from "./paneTransfer";

function file(path: string): FileEntry {
  const name = path.split("/").pop()!;
  return { name, path, isDirectory: false, size: 1, modified: "" } as FileEntry;
}
function dir(path: string): FileEntry {
  return { ...file(path), isDirectory: true };
}

const byteBased = { sessionId: "s1", queueCapable: false };
const FIVE = ["a", "b", "c", "d", "e"].map((n) => file(`/l/${n}`));

/** The uploaded local paths, in order. */
function uploaded(): string[] {
  return api.sessionUploadLocalFile.mock.calls.map((c) => c[1]);
}

/** The interruption toast (the one failure with Continue). */
function interruption(): ToastFailure {
  const call = ui.toast.failure.mock.calls.find(
    (c) => (c[0] as ToastFailure).action?.label === "Continue"
  );
  expect(call).toBeDefined();
  return call![0] as ToastFailure;
}

/** Let a Continue's run finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

beforeEach(() => {
  vi.clearAllMocks();
  api.sessionUploadLocalFile.mockImplementation(async (_s: string, local: string) => {
    if (local === "/l/b") throw new Error("permission denied");
  });
});

describe("transfer-view copy of several items (#9134)", () => {
  it("stops at a failure with an interruption naming what failed and what was not tried", async () => {
    const ok = await copyBetweenPanes({
      from: "local",
      entries: FIVE,
      destDir: "/srv/app",
      remote: byteBased,
    });
    expect(ok).toBe(false);
    expect(uploaded()).toEqual(["/l/a", "/l/b"]);
    const toast = interruption();
    expect(toast.title).toBe("Couldn't copy “b”");
    expect(String(toast.reason)).toContain("permission denied");
    expect(toast.next).toContain("Not tried yet: “c”, “d” and “e”.");
    expect(toast.next).toContain("Continue skips “b”");
    expect(toast.cancel?.label).toBe("Stop");
    // Nothing summarises yet: the user decides first.
    expect(ui.toast.warning).not.toHaveBeenCalled();
  });

  it("copies the rest on Continue and counts what did not land", async () => {
    await copyBetweenPanes({
      from: "local",
      entries: FIVE,
      destDir: "/srv/app",
      remote: byteBased,
    });
    interruption().action!.onClick();
    await settle();
    expect(uploaded()).toEqual(["/l/a", "/l/b", "/l/c", "/l/d", "/l/e"]);
    expect(ui.toast.warning).toHaveBeenCalledWith("Copied 4 of 5 items to /srv/app", {
      description: "1 failed: “b”.",
      action: expect.objectContaining({ label: "Try again" }),
    });
  });

  it("leaves the rest untouched on Stop and says so", async () => {
    await copyBetweenPanes({
      from: "local",
      entries: FIVE,
      destDir: "/srv/app",
      remote: byteBased,
    });
    interruption().cancel!.onClick();
    await settle();
    expect(uploaded()).toEqual(["/l/a", "/l/b"]);
    expect(ui.toast.warning).toHaveBeenCalledWith("Copied 1 of 5 items to /srv/app", {
      description: "1 failed: “b”. 3 not tried: “c”, “d” and “e”.",
      action: expect.objectContaining({ label: "Try again" }),
    });
  });

  it("interrupts again at a second failure after Continue", async () => {
    api.sessionUploadLocalFile.mockImplementation(async (_s: string, local: string) => {
      if (local === "/l/b" || local === "/l/d") throw new Error("connection reset");
    });
    await copyBetweenPanes({ from: "local", entries: FIVE, destDir: "/srv", remote: byteBased });
    interruption().action!.onClick();
    await settle();
    const second = ui.toast.failure.mock.calls[1][0] as ToastFailure;
    expect(second.title).toBe("Couldn't copy “d”");
    expect(second.next).toContain("Not tried yet: “e”.");
    second.cancel!.onClick();
    expect(ui.toast.warning).toHaveBeenCalledWith("Copied 2 of 5 items to /srv", {
      description: "2 failed: “b” and “d”. 1 not tried: “e”.",
      action: expect.objectContaining({ label: "Try again" }),
    });
  });

  it("carries the summary on the last item's failure", async () => {
    await copyBetweenPanes({
      from: "local",
      entries: [file("/l/a"), file("/l/b")],
      destDir: "/srv",
      remote: byteBased,
    });
    const toast = ui.toast.failure.mock.calls[0][0] as ToastFailure;
    expect(toast.title).toBe("Couldn't copy “b”");
    expect(toast.action?.label).toBe("Try again");
    expect(toast.next).toBe("Copied 1 of 2 items to /srv. 1 failed: “b”.");
  });

  it("fails one item as before, without Continue", async () => {
    const ok = await copyBetweenPanes({
      from: "local",
      entries: [file("/l/b")],
      destDir: "/srv",
      remote: byteBased,
    });
    expect(ok).toBe(false);
    const toast = ui.toast.failure.mock.calls[0][0] as ToastFailure;
    expect(toast.title).toBe("Couldn't copy “b”");
    expect(toast.action).toBeUndefined();
    expect(toast.cancel).toBeUndefined();
  });
});

describe("transfer-view folder copy is recorded like a sidebar folder paste (#9134)", () => {
  it("records a folder upload and clears the record once it landed", async () => {
    api.localListDir.mockResolvedValue([file("/l/proj/x")]);
    await copyBetweenPanes({
      from: "local",
      entries: [dir("/l/proj")],
      destDir: "/srv",
      remote: byteBased,
    });
    expect(api.folderPasteBegin).toHaveBeenCalledWith(
      "copy",
      { sessionId: null, connectionId: null, label: "Local", path: "/l/proj" },
      { sessionId: "s1", connectionId: "conn-1", label: "web", path: "/srv/proj" }
    );
    expect(api.folderPasteEnd).toHaveBeenCalledWith("paste-1");
  });

  it("keeps the record of a folder download cut short, so its Retry can finish it", async () => {
    api.sessionListFiles.mockResolvedValue([file("/r/logs/x")]);
    api.sessionDownloadToLocalFile.mockRejectedValue(new Error("connection lost"));
    await copyBetweenPanes({
      from: "remote",
      entries: [dir("/r/logs")],
      destDir: "/home/u",
      remote: byteBased,
    });
    expect(api.folderPasteBegin).toHaveBeenCalledWith(
      "copy",
      expect.objectContaining({ sessionId: "s1", path: "/r/logs" }),
      expect.objectContaining({ sessionId: null, path: "/home/u/logs" })
    );
    expect(api.folderPasteEnd).not.toHaveBeenCalled();
  });
});

describe("a user's Cancel in the transfer view (#9402)", () => {
  const queued = { sessionId: "s1", queueCapable: true };

  it("ends the batch quietly: no failure toast, no Continue, the rest not tried", async () => {
    api.sessionUpload.mockImplementation(async (_s: string, local: string) => {
      if (local === "/l/b") throw new api.TransferTerminalError("cancelled", "Transfer cancelled");
      return 1;
    });
    const ok = await copyBetweenPanes({
      from: "local",
      entries: FIVE,
      destDir: "/srv/app",
      remote: queued,
    });
    expect(ok).toBe(false);
    expect(api.sessionUpload.mock.calls.map((c) => c[1])).toEqual(["/l/a", "/l/b"]);
    expect(ui.toast.failure).not.toHaveBeenCalled();
    expect(ui.toast.warning).not.toHaveBeenCalled();
    expect(ui.toast.dismiss).toHaveBeenCalled();
  });

  it("still interrupts on a real transfer error", async () => {
    api.sessionUpload.mockImplementation(async (_s: string, local: string) => {
      if (local === "/l/b") throw new api.TransferTerminalError("error", "connection lost");
      return 1;
    });
    await copyBetweenPanes({ from: "local", entries: FIVE, destDir: "/srv/app", remote: queued });
    expect(interruption().title).toBe("Couldn't copy “b”");
  });
});

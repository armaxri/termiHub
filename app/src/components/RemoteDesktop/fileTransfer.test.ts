import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import type { FileSideChannel } from "@/types/generated/FileSideChannel";
import type { RemoteDesktopUploadStarted } from "@/types/generated/RemoteDesktopUploadStarted";
import type { TransferProgress } from "@/services/api";
import { flushMacrotask } from "@/test/flushAsync";

const hoisted = vi.hoisted(() => ({
  upload: vi.fn(),
  cancel: vi.fn((_id: string) => Promise.resolve(true)),
  progress: null as ((p: TransferProgress) => void) | null,
  unlisten: vi.fn(),
  seed: vi.fn(),
  toast: {
    progress: vi.fn((_spec: { onStop?: () => void }) => "t1"),
    success: vi.fn(),
    error: vi.fn(),
    failure(f: ToastFailure) {
      return failureTo(this.error, f);
    },
    info: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock("@/services/api", () => ({
  remoteDesktopUpload: hoisted.upload,
  transferCancel: hoisted.cancel,
}));
vi.mock("@/services/events", () => ({
  onTransferProgress: vi.fn((cb: (p: TransferProgress) => void) => {
    hoisted.progress = cb;
    return Promise.resolve(hoisted.unlisten);
  }),
}));
import { onTransferProgress } from "@/services/events";
import { isBatchTransfer, resetBatchTransfersForTest } from "@/hooks/batchTransferToasts";
vi.mock("@/hooks/transferFeedback", () => ({ seedTransferQueueRow: hoisted.seed }));
vi.mock("@/components/ui", () => ({ toast: hoisted.toast }));

import {
  browseRoute,
  countLabel,
  dropSubject,
  routeCarrier,
  routeVia,
  SETTLEMENT_IDLE_MS,
  unavailableCopy,
  uploadGroups,
  uploadToRemoteDesktop,
} from "./fileTransfer";

const SSH: FileSideChannel = { kind: "ssh", host: "tiger-box", user: "arne", sameHost: true };
const AGENT: FileSideChannel = { kind: "agent", host: "lab-pi", user: "pi", sameHost: true };
const LINKED: FileSideChannel = {
  kind: "ssh",
  host: "tiger-box",
  user: "arne",
  sameHost: false,
  linkedConnection: "Tiger",
};

function started(ids: string[], extra: Partial<RemoteDesktopUploadStarted> = {}) {
  return {
    destDir: "/home/arne/Desktop",
    host: "tiger-box",
    transfers: ids.map((id) => ({
      transferId: id,
      localPath: `/local/${id}`,
      remotePath: `/home/arne/Desktop/${id}`,
    })),
    folders: 0,
    skipped: [],
    ...extra,
  } satisfies RemoteDesktopUploadStarted;
}

function settle(transferId: string, phase: "done" | "error" | "cancelled" | "transferring") {
  hoisted.progress?.({ transferId, phase } as TransferProgress);
}

describe("file transfer copy", () => {
  it("names the carrier and the account", () => {
    expect(routeVia(SSH)).toBe("via SFTP on the jump host (arne@tiger-box)");
    expect(routeVia(AGENT)).toBe("via the termiHub agent on lab-pi");
    expect(routeVia({ ...SSH, user: "" })).toBe("via SFTP on the jump host (tiger-box)");
    expect(routeCarrier(SSH)).toContain("host key verified");
    expect(routeCarrier(AGENT)).toBe("termiHub agent (pi@lab-pi)");
  });

  it("names the account and carrier on the File Browser's route line (#4193)", () => {
    expect(browseRoute(SSH)).toBe("arne@tiger-box · SFTP via jump host");
    expect(browseRoute(AGENT)).toBe("pi@lab-pi · termiHub agent");
  });

  it("names a linked SSH connection as the carrier, not a tunnel (#4194)", () => {
    expect(routeVia(LINKED)).toBe("via SFTP over the linked SSH connection Tiger (arne@tiger-box)");
    expect(routeCarrier(LINKED)).toBe(
      "SFTP via the linked SSH connection Tiger (arne@tiger-box, host key verified)"
    );
    expect(browseRoute(LINKED)).toBe("arne@tiger-box · SFTP via the linked SSH connection Tiger");
  });

  it("says why there is no transfer and how to enable it", () => {
    expect(unavailableCopy("noRoute").hint).toContain("link a saved SSH connection");
    expect(unavailableCopy("noRoute").hint).toContain("Add a jump host");
    expect(unavailableCopy("disabled").hint).toContain("Turn on File transfer");
    expect(unavailableCopy("viewOnly").hint).toContain("View-only");
  });

  it("describes a drop by its one name or a count", () => {
    expect(dropSubject(["/a/report.pdf"])).toBe("report.pdf");
    expect(dropSubject(["C:\\x\\notes.md"])).toBe("notes.md");
    expect(dropSubject(["/a", "/b"])).toBe("2 files");
    expect(countLabel(1)).toBe("1 file");
    expect(countLabel(3, "folder")).toBe("3 folders");
  });
});

describe("uploadGroups (#9287)", () => {
  it("gives each dropped folder its own group, on either separator", () => {
    const groups = uploadGroups(
      ["C:\\l\\a", "/l/b/"],
      [
        { transferId: "1", localPath: "C:\\l\\a\\x", remotePath: "/d/a/x" },
        { transferId: "2", localPath: "/l/b/y/z", remotePath: "/d/b/y/z" },
        { transferId: "3", localPath: "/l/b/w", remotePath: "/d/b/w" },
      ]
    );
    expect(groups.get("1")?.destination).toBe("/d/a");
    expect(groups.get("2")?.destination).toBe("/d/b");
    expect(groups.get("3")).toBe(groups.get("2"));
    expect(groups.get("1")).not.toBe(groups.get("2"));
  });

  it("does not take a sibling with a shared name start for the folder's file", () => {
    const groups = uploadGroups(
      ["/l/a"],
      [{ transferId: "1", localPath: "/l/ab", remotePath: "/d/ab" }]
    );
    expect(groups.size).toBe(0);
  });
});

describe("uploadToRemoteDesktop", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.progress = null;
  });

  it("queues, seeds rows and toasts one summary when every file is done", async () => {
    hoisted.upload.mockResolvedValue(started(["a", "b"]));
    const result = await uploadToRemoteDesktop("rd-1", ["/l/a", "/l/b"]);

    expect(hoisted.upload).toHaveBeenCalledWith("rd-1", ["/l/a", "/l/b"], undefined);
    expect(result?.transfers).toHaveLength(2);
    expect(hoisted.seed).toHaveBeenCalledWith(
      expect.objectContaining({ transferId: "a", sessionId: "rd-1", direction: "upload" })
    );
    // The shared progress toast (#9518), with Stop once the files are queued.
    expect(hoisted.toast.progress).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: "t1",
        title: "Uploading 2 files to /home/arne/Desktop on tiger-box…",
        onStop: expect.any(Function),
      })
    );
    settle("a", "done");
    expect(hoisted.toast.success).not.toHaveBeenCalled();
    settle("b", "done");
    await flushMacrotask();
    expect(hoisted.toast.success).toHaveBeenCalledWith(
      "Uploaded 2 files to /home/arne/Desktop on tiger-box",
      expect.objectContaining({ id: "t1" })
    );
    expect(hoisted.unlisten).toHaveBeenCalled();
  });

  it("shows Hide only while the upload starts: nothing is queued to stop yet (#9518)", async () => {
    let first: unknown;
    hoisted.upload.mockImplementation(async () => {
      first = hoisted.toast.progress.mock.calls[0]?.[0];
      return started(["a"]);
    });
    await uploadToRemoteDesktop("rd-1", ["/l/a", "/l/b"]);
    expect(first).toEqual(
      expect.objectContaining({
        title: "Uploading 2 files…",
        testId: "remote-desktop-upload-toast",
      })
    );
    expect((first as { onStop?: unknown }).onStop).toBeUndefined();
  });

  it("Stop cancels every upload of the batch and the summary counts what landed (#9518)", async () => {
    hoisted.upload.mockResolvedValue(started(["a", "b", "c"]));
    await uploadToRemoteDesktop("rd-1", ["/l/a", "/l/b", "/l/c"]);
    settle("a", "done");
    const calls = hoisted.toast.progress.mock.calls;
    const spec = calls[calls.length - 1]?.[0];
    spec?.onStop?.();
    expect(hoisted.cancel.mock.calls.map((c) => c[0])).toEqual(["a", "b", "c"]);
    settle("b", "cancelled");
    settle("c", "cancelled");
    await flushMacrotask();
    expect(hoisted.toast.success).toHaveBeenCalledWith(
      "Uploaded 1 file to /home/arne/Desktop on tiger-box",
      expect.objectContaining({ id: "t1", description: "2 stopped" })
    );
  });

  it("seeds a dropped folder's files with one folder group, a lone file with none (#9287)", async () => {
    hoisted.upload.mockResolvedValue({
      destDir: "/home/arne/Desktop",
      host: "tiger-box",
      transfers: [
        { transferId: "a", localPath: "/l/photos/a.jpg", remotePath: "/d/photos (1)/a.jpg" },
        {
          transferId: "b",
          localPath: "/l/photos/sub/b.jpg",
          remotePath: "/d/photos (1)/sub/b.jpg",
        },
        { transferId: "c", localPath: "/l/notes.md", remotePath: "/d/notes.md" },
      ],
      folders: 2,
      skipped: [],
    } satisfies RemoteDesktopUploadStarted);
    await uploadToRemoteDesktop("rd-1", ["/l/photos", "/l/notes.md"]);

    type Seed = { transferId: string; group?: unknown };
    const seeds = new Map(
      hoisted.seed.mock.calls.map((call) => {
        const seed = call[0] as Seed;
        return [seed.transferId, seed];
      })
    );
    const group = seeds.get("a")?.group;
    expect(group).toEqual({
      id: expect.any(String),
      name: "photos (1)",
      destination: "/d/photos (1)",
    });
    expect(seeds.get("b")?.group).toBe(group);
    expect(seeds.get("c")?.group).toBeUndefined();
  });

  it("listens before queueing so a transfer that settles at once is counted", async () => {
    hoisted.upload.mockImplementation(async () => {
      settle("fast", "done");
      return started(["fast"]);
    });
    await uploadToRemoteDesktop("rd-1", ["/l/fast"]);
    await flushMacrotask();
    expect(hoisted.toast.success).toHaveBeenCalledWith(
      "Uploaded 1 file to /home/arne/Desktop on tiger-box",
      expect.anything()
    );
  });

  it("reports failed files and the skipped ones", async () => {
    hoisted.upload.mockResolvedValue(
      started(["a", "b"], {
        skipped: [{ localPath: "/l/link", reason: "symbolic links are not followed" }],
      })
    );
    await uploadToRemoteDesktop("rd-1", ["/l/a", "/l/b", "/l/link"]);
    settle("a", "done");
    settle("b", "error");
    await flushMacrotask();
    expect(hoisted.toast.error).toHaveBeenCalledWith(
      "Uploaded 1 of 2 files to /home/arne/Desktop on tiger-box",
      expect.objectContaining({
        description: expect.stringContaining("1 skipped (symbolic links are not followed)"),
      })
    );
  });

  it("toasts the backend's refusal and queues nothing", async () => {
    hoisted.upload.mockRejectedValue("File transfer is not available in a view-only session");
    expect(await uploadToRemoteDesktop("rd-1", ["/l/a"])).toBeNull();
    expect(hoisted.toast.error).toHaveBeenCalledWith(
      "Couldn't upload the files — File transfer is not available in a view-only session",
      expect.objectContaining({ id: "t1" })
    );
    expect(hoisted.seed).not.toHaveBeenCalled();
    expect(hoisted.unlisten).toHaveBeenCalled();
  });

  it("says so when nothing could be uploaded", async () => {
    hoisted.upload.mockResolvedValue(
      started([], {
        skipped: [{ localPath: "/l/link", reason: "symbolic links are not followed" }],
      })
    );
    await uploadToRemoteDesktop("rd-1", ["/l/link"], "~/in");
    expect(hoisted.upload).toHaveBeenCalledWith("rd-1", ["/l/link"], "~/in");
    expect(hoisted.toast.error).toHaveBeenCalledWith(
      "Nothing was uploaded to /home/arne/Desktop on tiger-box",
      expect.anything()
    );
  });

  it("offers Reveal on the summary, opening the destination (#4193)", async () => {
    const onReveal = vi.fn();
    hoisted.upload.mockResolvedValue(started(["a"]));
    await uploadToRemoteDesktop("rd-1", ["/l/a"], undefined, onReveal);
    settle("a", "done");
    await flushMacrotask();
    const opts = (
      hoisted.toast.success.mock.calls[0] as unknown as [string, { action?: unknown }]
    )[1];
    const action = opts.action as { label: string; onClick: () => void };
    expect(action.label).toBe("Reveal");
    action.onClick();
    expect(onReveal).toHaveBeenCalledWith("/home/arne/Desktop");
  });

  it("offers no Reveal when a file failed or without a browser", async () => {
    hoisted.upload.mockResolvedValue(started(["a", "b"]));
    await uploadToRemoteDesktop("rd-1", ["/l/a", "/l/b"], undefined, vi.fn());
    settle("a", "done");
    settle("b", "error");
    await flushMacrotask();
    expect(hoisted.toast.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.not.objectContaining({ action: expect.anything() })
    );

    vi.clearAllMocks();
    hoisted.upload.mockResolvedValue(started(["c"]));
    await uploadToRemoteDesktop("rd-1", ["/l/c"]);
    settle("c", "done");
    await flushMacrotask();
    expect(hoisted.toast.success).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ action: undefined })
    );
  });

  it("stays quiet when the user cancelled every upload", async () => {
    hoisted.upload.mockResolvedValue(started(["a"]));
    await uploadToRemoteDesktop("rd-1", ["/l/a"]);
    settle("a", "cancelled");
    await flushMacrotask();
    expect(hoisted.toast.dismiss).toHaveBeenCalledWith("t1");
    expect(hoisted.toast.success).not.toHaveBeenCalled();
  });

  describe("the summary always resolves (#4348)", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      resetBatchTransfersForTest();
    });
    afterEach(() => vi.useRealTimers());

    it("points to Transfers after a stall instead of spinning forever", async () => {
      hoisted.upload.mockResolvedValue(started(["a", "b"]));
      await uploadToRemoteDesktop("rd-1", ["/l/a", "/l/b"]);
      settle("a", "done");
      // Progress of a tracked upload restarts the inactivity bound.
      await vi.advanceTimersByTimeAsync(SETTLEMENT_IDLE_MS - 1);
      settle("b", "transferring");
      await vi.advanceTimersByTimeAsync(SETTLEMENT_IDLE_MS - 1);
      expect(hoisted.toast.info).not.toHaveBeenCalled();
      expect(hoisted.unlisten).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(hoisted.unlisten).toHaveBeenCalledTimes(1);
      expect(hoisted.toast.info).toHaveBeenCalledWith(
        "Upload to /home/arne/Desktop on tiger-box — see Transfers",
        expect.objectContaining({ id: "t1", description: "1 of 2 files done so far" })
      );
      // A file that settles later gets its own per-file toast again.
      expect(isBatchTransfer({ transferId: "b", sessionId: "x", direction: "upload" })).toBe(false);
    });

    it("stops listening and resolves the toast when the session closes", async () => {
      const abort = new AbortController();
      hoisted.upload.mockResolvedValue(started(["a"]));
      await uploadToRemoteDesktop("rd-1", ["/l/a"], undefined, undefined, abort.signal);
      abort.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(hoisted.unlisten).toHaveBeenCalledTimes(1);
      expect(hoisted.toast.info).toHaveBeenCalledWith(
        expect.stringContaining("see Transfers"),
        expect.objectContaining({ id: "t1" })
      );
      expect(vi.getTimerCount()).toBe(0);
    });

    it("resolves the progress toast when the progress listener cannot register", async () => {
      vi.mocked(onTransferProgress).mockRejectedValueOnce(new Error("no event bridge"));
      expect(await uploadToRemoteDesktop("rd-1", ["/l/a"])).toBeNull();
      expect(hoisted.upload).not.toHaveBeenCalled();
      expect(hoisted.toast.error).toHaveBeenCalledWith(
        "Couldn't upload the files — no event bridge",
        expect.objectContaining({ id: "t1" })
      );
      // The batch window closed again: later uploads on the session toast normally.
      expect(isBatchTransfer({ transferId: "z", sessionId: "rd-1", direction: "upload" })).toBe(
        false
      );
    });

    it("claims its files so the per-file toasts stay quiet", async () => {
      hoisted.upload.mockImplementation(async () => {
        // Settling before the ids are known: covered by the batch window.
        expect(isBatchTransfer({ transferId: "q", sessionId: "rd-1", direction: "upload" })).toBe(
          true
        );
        return started(["a"]);
      });
      await uploadToRemoteDesktop("rd-1", ["/l/a"]);
      expect(isBatchTransfer({ transferId: "a", sessionId: "rd-1", direction: "upload" })).toBe(
        true
      );
      expect(isBatchTransfer({ transferId: "q", sessionId: "rd-1", direction: "upload" })).toBe(
        false
      );
    });
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * One report per grouped copy (#9403): a folder copy or a multi-file batch
 * toasts once, when it settled, never once per file; and an outcome whose
 * toast is skipped because the summary line is on screen is announced.
 */

let emit: ((progress: TransferProgress) => void) | undefined;

vi.mock("@/services/events", () => ({
  onTransferProgress: vi.fn((cb: (progress: TransferProgress) => void) => {
    emit = cb;
    return Promise.resolve(() => undefined);
  }),
  onSessionOwnershipChanged: vi.fn(() => Promise.resolve(() => undefined)),
}));

const transfersQueue = vi.hoisted(() => ({ rows: {} as Record<string, unknown> }));
vi.mock("@/store/transfersBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/store/transfersBridge")>();
  return {
    ...actual,
    currentTransfersView: () => ({ queue: transfersQueue.rows, minimized: false }),
  };
});

vi.mock("@/components/ui", () => ({
  toast: {
    success: vi.fn((_message: unknown, _opts?: unknown) => undefined),
    error: vi.fn((_message: unknown, _opts?: unknown) => undefined),
    failure: vi.fn((_failure: unknown) => undefined),
    info: vi.fn((_message: unknown, _opts?: unknown) => undefined),
    loading: vi.fn((_message: unknown, _opts?: unknown) => "toast-id"),
    dismiss: vi.fn((_id?: unknown) => undefined),
  },
}));

vi.mock("@/services/announcer", () => ({ announce: vi.fn() }));

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  listSessionOwners: vi.fn(() => Promise.resolve({})),
  transferRetry: vi.fn(() => Promise.resolve(true)),
}));

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { useTransferEvents } from "./useTransferEvents";
import {
  holdTransferGroup,
  openGroupedStart,
  registerGroupedTransfer,
  resetBatchTransfersForTest,
} from "./batchTransferToasts";
import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";
import { announce } from "@/services/announcer";
import {
  hostTransferSummary,
  resetTransferSummaries,
} from "@/components/TransferQueue/transferSummaryVisibility";
import { transferRetry, type TransferProgress } from "@/services/api";
import type { TransferGroup } from "@/types/transfer";

function settled(
  transferId: string,
  phase: TransferProgress["phase"],
  overrides: Partial<TransferProgress> = {}
): TransferProgress {
  return {
    transferId,
    sessionId: "sess-a",
    direction: "download",
    fileName: `${transferId}.txt`,
    transferred: 0,
    total: 100,
    phase,
    ...overrides,
  };
}

const SITE: TransferGroup = { id: "g-site", name: "site", destination: "/srv/app/site" };
const BATCH: TransferGroup = { id: "g-batch", name: "40 files", destination: "/home/u/Downloads" };

describe("useTransferEvents — one report per grouped copy (#9403)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    transfersQueue.rows = {};
    resetTransferSummaries();
    resetBatchTransfersForTest();
    vi.clearAllMocks();
    function Harness() {
      useTransferEvents();
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
      await Promise.resolve();
      await Promise.resolve();
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function send(progress: TransferProgress): void {
    act(() => emit?.(progress));
  }

  it("a folder upload with 12 dropped-connection failures raises one toast, with Retry failed", () => {
    const release = holdTransferGroup(SITE);
    const ids = Array.from({ length: 12 }, (_, i) => `up${i}`);
    for (const id of ids) registerGroupedTransfer(id, "sess-a", "upload", SITE);
    for (const id of ids) {
      send(
        settled(id, "error", {
          direction: "upload",
          message: "connection lost",
        })
      );
    }
    // The copy is still running: nothing yet.
    expect(vi.mocked(toast.failure)).not.toHaveBeenCalled();
    act(() => release());
    expect(vi.mocked(toast.failure)).toHaveBeenCalledTimes(1);
    const failure = vi.mocked(toast.failure).mock.calls[0][0] as {
      title: string;
      reason: unknown;
      next: string;
      action: { label: string; onClick: () => void };
      link: { label: string };
    };
    expect(failure.title).toBe("Couldn't upload 12 files to /srv/app/site");
    expect(failure.reason).toBe("connection lost");
    expect(failure.next).toBe("Uploaded 0 of 12 files.");
    // Retry may fix a dropped connection; a permission failure gets no Retry (#9743).
    expect(failure.action.label).toBe("Retry failed (12)");
    expect(failure.link.label).toBe("Show transfers");
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    failure.action.onClick();
    expect(vi.mocked(transferRetry)).toHaveBeenCalledTimes(12);
  });

  it("a 40-file download from the transfer view raises one toast", () => {
    const release = holdTransferGroup(BATCH);
    const ids = Array.from({ length: 40 }, (_, i) => `d${i}`);
    for (const id of ids) registerGroupedTransfer(id, "sess-a", "download", BATCH);
    for (const id of ids) send(settled(id, "done"));
    act(() => release());
    expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.success).mock.calls[0][0]).toBe(
      "Downloaded 40 files to /home/u/Downloads"
    );
    expect(vi.mocked(toast.failure)).not.toHaveBeenCalled();
  });

  it("a serial folder copy does not report while its initiator still holds it", () => {
    const release = holdTransferGroup(SITE);
    registerGroupedTransfer("f1", "sess-a", "download", SITE);
    send(settled("f1", "done"));
    registerGroupedTransfer("f2", "sess-a", "download", SITE);
    send(settled("f2", "done"));
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    act(() => release());
    expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.success).mock.calls[0][0]).toBe("Downloaded 2 files to /srv/app/site");
  });

  it("counts against the planned files and reports a cancelled rest quietly", () => {
    const planned = { ...SITE, totalFiles: 5 };
    const release = holdTransferGroup(planned);
    registerGroupedTransfer("p1", "sess-a", "download", planned);
    registerGroupedTransfer("p2", "sess-a", "download", planned);
    send(settled("p1", "done"));
    send(settled("p2", "cancelled"));
    act(() => release());
    expect(vi.mocked(toast.success).mock.calls[0][0]).toBe(
      "Downloaded 1 of 5 files to /srv/app/site"
    );
  });

  it("a group the user cancelled whole stays quiet", () => {
    const release = holdTransferGroup(BATCH);
    registerGroupedTransfer("c1", "sess-a", "download", BATCH);
    send(settled("c1", "cancelled"));
    act(() => release());
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.failure)).not.toHaveBeenCalled();
  });

  it("a file that settles before its start returned its id counts for its group", () => {
    const release = holdTransferGroup(BATCH);
    const close = openGroupedStart("sess-a", "download");
    send(settled("fast", "done"));
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    registerGroupedTransfer("fast", "sess-a", "download", BATCH);
    act(() => close());
    act(() => release());
    expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.success).mock.calls[0][0]).toBe(
      "Downloaded 1 file to /home/u/Downloads"
    );
  });

  it("an ungrouped file held back while a grouped start was open toasts on its own after", () => {
    const close = openGroupedStart("sess-a", "download");
    send(settled("lone", "done"));
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    act(() => close());
    expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.success).mock.calls[0][0]).toBe("Downloaded lone.txt");
  });

  it("a file the panel shows under a folder row never toasts on its own", () => {
    transfersQueue.rows = { old: { id: "old", group: SITE } };
    send(settled("old", "error", { message: "gone" }));
    send(settled("old", "done"));
    expect(vi.mocked(toast.failure)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
  });

  it("announces a finished file whose toast the on-screen summary line replaces", () => {
    hostTransferSummary("sess-a");
    send(settled("t1", "done", { fileName: "report.pdf" }));
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    expect(vi.mocked(announce)).toHaveBeenCalledWith("report.pdf downloaded");
  });

  it("announces a landed group whose toast the on-screen summary line replaces", () => {
    hostTransferSummary("sess-a");
    const release = holdTransferGroup(BATCH);
    registerGroupedTransfer("h1", "sess-a", "download", BATCH);
    registerGroupedTransfer("h2", "sess-a", "download", BATCH);
    send(settled("h1", "done"));
    send(settled("h2", "done"));
    act(() => release());
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    expect(vi.mocked(announce)).toHaveBeenCalledWith("Downloaded 2 files to /home/u/Downloads");
  });
});

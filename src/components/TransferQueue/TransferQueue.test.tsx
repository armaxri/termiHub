import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve("persisted-id")),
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
  transferPause: vi.fn(() => Promise.resolve(true)),
  transferResume: vi.fn(() => Promise.resolve(true)),
  transferCancel: vi.fn(() => Promise.resolve(true)),
  transferRetry: vi.fn(() => Promise.resolve(true)),
}));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: {
      success: vi.fn(),
      error: vi.fn(),
      failure: vi.fn(),
      info: vi.fn(),
      loading: vi.fn(),
      dismiss: vi.fn(),
    },
  };
});

import { TransferQueue, TRANSFER_PANEL_AUTO_COLLAPSE_MS, countRowsBelow } from "./TransferQueue";
import { TransferQueueIndicator } from "./TransferQueueIndicator";
import { resetTransferSummaries, showTransferSummary } from "./transferSummaryVisibility";
import { TooltipProvider, toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { transferCancel, transferPause, transferResume, transferRetry } from "@/services/api";
import { ensureTransfersSubscribed, currentTransfersView } from "@/store/transfersBridge";
import { seedLayoutState } from "@/test/layoutState";
import type { TransferEntry } from "@/types/transfer";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import {
  fakeTransferEntry,
  installTransferHarness,
  transfersView,
  type FakeTransferTransport,
} from "@/test/transferHarness";

function entry(overrides: Partial<TransferEntry> = {}): TransferEntry {
  return fakeTransferEntry("t1", {
    sessionId: "sess-a",
    name: "file.txt",
    state: "active",
    transferred: 10,
    totalBytes: 100,
    percent: 10,
    speedBytesPerSec: null,
    ...overrides,
  });
}

let container: HTMLDivElement;
let root: Root;
let transport: FakeTransferTransport;
let teardown: () => void;

/** Seed the authoritative region with the given rows (the panel renders from it). */
function seed(entries: TransferEntry[], minimized = false) {
  transport.seed(transfersView(entries, minimized));
}

/**
 * Seed a single live tab owning `sessionId` with the given `connectionType`, so
 * a test can pin that transfer controls render the same for every session
 * type (#3304).
 */
function seedLiveTab(connectionType: string, sessionId = "sess-a") {
  const tab: TerminalTab = {
    id: "tab-1",
    sessionId,
    title: sessionId,
    connectionType,
    contentType: "file-browser",
    config: { type: connectionType, config: {} },
    panelId: "leaf-1",
    isActive: true,
  };
  const leaf: LeafPanel = { type: "leaf", id: "leaf-1", tabs: [tab], activeTabId: "tab-1" };
  seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
}

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function queryAll(selector: string): Element[] {
  return Array.from(container.querySelectorAll(selector));
}

const flush = () => act(async () => await Promise.resolve());

describe("TransferQueue panel", () => {
  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState());
    ({ transport, teardown } = installTransferHarness());
    await ensureTransfersSubscribed();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    teardown();
  });

  it("renders nothing when the queue is empty", () => {
    seed([]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    expect(query("transfer-queue")).toBeNull();
  });

  it("renders a row per transfer", () => {
    seed([entry({ id: "t1" }), entry({ id: "t2", name: "other.bin" })]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    expect(query("transfer-queue")).not.toBeNull();
    expect(queryAll('[data-testid="transfer-row"]')).toHaveLength(2);
  });

  it("is a named Transfers region with its rows as a list (#6596)", () => {
    seed([entry({ id: "t1" }), entry({ id: "t2", name: "other.bin" })]);
    renderQueue();
    const panel = query("transfer-queue")!;
    expect(panel.tagName).toBe("SECTION");
    expect(panel.getAttribute("aria-label")).toBe("Transfers");
    const list = query("transfer-queue-list")!;
    expect(list.getAttribute("role")).toBe("list");
    const items = Array.from(list.children);
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item.getAttribute("role")).toBe("listitem");
      expect(item.querySelector('[data-testid="transfer-row"]')).not.toBeNull();
    }
  });

  it("lists running transfers above failed and finished ones (#6599)", () => {
    seed([
      entry({ id: "f1", name: "failed-1", state: "failed", error: "Connection reset by peer" }),
      entry({ id: "c1", name: "done", state: "completed", percent: 100 }),
      entry({ id: "f2", name: "failed-2", state: "failed", error: "Permission denied" }),
      entry({ id: "q1", name: "waiting", state: "queued" }),
      entry({ id: "a1", name: "running", state: "active" }),
      entry({ id: "p1", name: "held", state: "paused" }),
    ]);
    renderQueue();
    const names = queryAll('[data-testid="transfer-row-name"]').map((el) => el.textContent);
    expect(names).toEqual(["running", "held", "waiting", "failed-1", "failed-2", "done"]);
  });

  it("shows no 'more' hint while every row is in view", () => {
    seed([entry({ id: "t1" })]);
    renderQueue();
    expect(query("transfer-queue-more")).toBeNull();
  });

  function renderQueue() {
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
  }

  it("shows the overall rate and ETA in the footer (PROD-038)", () => {
    seed([
      entry({ id: "t1", transferred: 0, totalBytes: 2048 * 10, speedBytesPerSec: 1024 }),
      entry({ id: "t2", transferred: 0, totalBytes: 2048 * 10, speedBytesPerSec: 1024 }),
    ]);
    renderQueue();
    // 40 KB remaining at 2 KB/s → 20 s.
    expect(query("transfer-queue-throughput")?.textContent).toBe("2 KB/s · ~20s left");
  });

  it("shows the rate but no ETA when a pending size is unknown (PROD-038)", () => {
    seed([
      entry({ id: "t1", speedBytesPerSec: 1024 }),
      entry({ id: "t2", totalBytes: null, percent: null, speedBytesPerSec: 1024 }),
    ]);
    renderQueue();
    expect(query("transfer-queue-throughput")?.textContent).toBe("2 KB/s");
  });

  it("hides the footer throughput when every transfer is paused (PROD-038)", () => {
    seed([entry({ state: "paused", speedBytesPerSec: null })]);
    renderQueue();
    expect(query("transfer-queue")).not.toBeNull();
    expect(query("transfer-queue-throughput")).toBeNull();
  });

  it("hides the panel when minimized (indicator takes over)", () => {
    seed([entry()], true);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    expect(query("transfer-queue")).toBeNull();
  });

  it("Minimize dispatches transfer.setMinimized(true)", async () => {
    seed([entry()]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    act(() => query("transfer-minimize")?.click());
    await flush();
    expect(transport.dispatched).toContainEqual(
      expect.objectContaining({ kind: "transfer.setMinimized", payload: { minimized: true } })
    );
    expect(currentTransfersView().minimized).toBe(true);
  });

  it("Clear Completed dispatches transfer.clearCompleted, dropping only completed rows", async () => {
    seed([entry({ id: "done", state: "completed" }), entry({ id: "live", state: "active" })]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    act(() => query("transfer-clear-completed")?.click());
    await flush();
    expect(transport.kinds()).toContain("transfer.clearCompleted");
    const q = currentTransfersView().queue;
    expect(q["done"]).toBeUndefined();
    expect(q["live"]).toBeDefined();
  });

  it("Cancel All cancels every non-terminal transfer", async () => {
    seed([
      entry({ id: "a", state: "active" }),
      entry({ id: "q", state: "queued" }),
      entry({ id: "p", state: "paused" }),
      entry({ id: "done", state: "completed" }),
    ]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    await act(async () => {
      query("transfer-cancel-all")?.click();
    });
    expect(transferCancel).toHaveBeenCalledWith("a");
    expect(transferCancel).toHaveBeenCalledWith("q");
    expect(transferCancel).toHaveBeenCalledWith("p");
    expect(transferCancel).not.toHaveBeenCalledWith("done");
  });

  // #5625 (R-097): with nothing left to cancel, "Cancel all" is noise.
  it("hides Cancel all when every transfer has finished", () => {
    seed([entry({ id: "done", state: "completed" }), entry({ id: "bad", state: "failed" })]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    expect(query("transfer-queue")).not.toBeNull();
    expect(query("transfer-cancel-all")).toBeNull();
  });

  it("shows Cancel all while a transfer is still pending", () => {
    seed([entry({ id: "live", state: "queued" })]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    expect(query("transfer-cancel-all")).not.toBeNull();
  });

  // #5625 (R-028): the panel gets out of the way once its work is done. It
  // collapses into the status-bar indicator a moment after every transfer has
  // completed, and comes back by itself when a new transfer starts.
  describe("auto-collapse", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("is a named Transfers region with its rows as a list (#6596)", () => {
      seed([entry({ id: "t1" }), entry({ id: "t2", name: "other.bin" })]);
      renderQueue();
      const panel = query("transfer-queue")!;
      expect(panel.tagName).toBe("SECTION");
      expect(panel.getAttribute("aria-label")).toBe("Transfers");
      const list = query("transfer-queue-list")!;
      expect(list.getAttribute("role")).toBe("list");
      const items = Array.from(list.children);
      expect(items).toHaveLength(2);
      for (const item of items) {
        expect(item.getAttribute("role")).toBe("listitem");
        expect(item.querySelector('[data-testid="transfer-row"]')).not.toBeNull();
      }
    });

    it("lists running transfers above failed and finished ones (#6599)", () => {
      seed([
        entry({ id: "f1", name: "failed-1", state: "failed", error: "Connection reset by peer" }),
        entry({ id: "c1", name: "done", state: "completed", percent: 100 }),
        entry({ id: "f2", name: "failed-2", state: "failed", error: "Permission denied" }),
        entry({ id: "q1", name: "waiting", state: "queued" }),
        entry({ id: "a1", name: "running", state: "active" }),
        entry({ id: "p1", name: "held", state: "paused" }),
      ]);
      renderQueue();
      const names = queryAll('[data-testid="transfer-row-name"]').map((el) => el.textContent);
      expect(names).toEqual(["running", "held", "waiting", "failed-1", "failed-2", "done"]);
    });

    it("shows no 'more' hint while every row is in view", () => {
      seed([entry({ id: "t1" })]);
      renderQueue();
      expect(query("transfer-queue-more")).toBeNull();
    });

    function renderQueue() {
      act(() =>
        root.render(
          <TooltipProvider>
            <TransferQueue />
          </TooltipProvider>
        )
      );
    }

    function update(entries: TransferEntry[], minimized = currentTransfersView().minimized) {
      act(() => seed(entries, minimized));
    }

    it("collapses a moment after every transfer has completed", () => {
      seed([entry({ id: "a", state: "active" })]);
      renderQueue();
      update([entry({ id: "a", state: "completed", percent: 100 })]);
      // "done" stays readable for a moment before the panel collapses.
      act(() => vi.advanceTimersByTime(TRANSFER_PANEL_AUTO_COLLAPSE_MS - 1));
      expect(query("transfer-queue")).not.toBeNull();
      act(() => vi.advanceTimersByTime(1));
      expect(transport.dispatched).toContainEqual(
        expect.objectContaining({ kind: "transfer.setMinimized", payload: { minimized: true } })
      );
      expect(currentTransfersView().minimized).toBe(true);
      expect(query("transfer-queue")).toBeNull();
    });

    it("stays open while a failed or cancelled row needs attention", () => {
      seed([entry({ id: "a", state: "active" }), entry({ id: "b", state: "active" })]);
      renderQueue();
      update([entry({ id: "a", state: "completed" }), entry({ id: "b", state: "failed" })]);
      act(() => vi.advanceTimersByTime(TRANSFER_PANEL_AUTO_COLLAPSE_MS * 2));
      expect(currentTransfersView().minimized).toBe(false);
      expect(query("transfer-queue")).not.toBeNull();
    });

    it("does not collapse while a transfer is still running", () => {
      seed([entry({ id: "a", state: "completed" }), entry({ id: "b", state: "active" })]);
      renderQueue();
      act(() => vi.advanceTimersByTime(TRANSFER_PANEL_AUTO_COLLAPSE_MS * 2));
      expect(currentTransfersView().minimized).toBe(false);
    });

    it("does not collapse again after the user reopens the same finished set", () => {
      seed([entry({ id: "a", state: "active" })]);
      renderQueue();
      update([entry({ id: "a", state: "completed" })]);
      act(() => vi.advanceTimersByTime(TRANSFER_PANEL_AUTO_COLLAPSE_MS));
      expect(currentTransfersView().minimized).toBe(true);
      // The user clicks the status-bar indicator to look at the finished rows.
      update([entry({ id: "a", state: "completed" })], false);
      act(() => vi.advanceTimersByTime(TRANSFER_PANEL_AUTO_COLLAPSE_MS * 2));
      expect(currentTransfersView().minimized).toBe(false);
      expect(query("transfer-queue")).not.toBeNull();
    });

    it("reopens by itself when a new transfer starts after an auto-collapse", () => {
      seed([entry({ id: "a", state: "active" })]);
      renderQueue();
      update([entry({ id: "a", state: "completed" })]);
      act(() => vi.advanceTimersByTime(TRANSFER_PANEL_AUTO_COLLAPSE_MS));
      expect(currentTransfersView().minimized).toBe(true);
      update([entry({ id: "a", state: "completed" }), entry({ id: "b", state: "active" })]);
      expect(currentTransfersView().minimized).toBe(false);
      expect(query("transfer-queue")).not.toBeNull();
    });

    it("keeps a panel the user minimized minimized when a new transfer starts", () => {
      seed([entry({ id: "a", state: "active" })], true);
      renderQueue();
      update([entry({ id: "a", state: "active" }), entry({ id: "b", state: "queued" })]);
      act(() => vi.advanceTimersByTime(TRANSFER_PANEL_AUTO_COLLAPSE_MS * 2));
      expect(currentTransfersView().minimized).toBe(true);
    });
  });

  // Honest controls (audit FEC-004 / UX-016): the per-row actions must reflect
  // the real backend outcome — success only on a true state change, an accurate
  // message on a silent no-op, and an error toast on a rejection.
  function renderPanel(entries: TransferEntry[]) {
    // An SSH (SFTP) session: its queued transfers support Pause/Resume/Retry
    // since PROD-0012 (#3304), so the honest-control tests run against it.
    seedLiveTab("ssh");
    seed(entries);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
  }

  it("Pause raises no toast when the backend accepts it (returns true)", async () => {
    vi.mocked(transferPause).mockResolvedValueOnce(true);
    renderPanel([entry({ id: "t1", state: "active" })]);
    await act(async () => {
      query("transfer-pause")?.click();
    });
    expect(transferPause).toHaveBeenCalledWith("t1");
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("Pause does NOT toast success on a backend no-op (returns false)", async () => {
    vi.mocked(transferPause).mockResolvedValueOnce(false);
    renderPanel([entry({ id: "t1", state: "active" })]);
    await act(async () => {
      query("transfer-pause")?.click();
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("Pause isn't available for this transfer");
  });

  it("Pause surfaces an error toast (not silence) when the command rejects", async () => {
    vi.mocked(transferPause).mockRejectedValueOnce(new Error("session gone"));
    renderPanel([entry({ id: "t1", state: "active" })]);
    await act(async () => {
      query("transfer-pause")?.click();
    });
    expect(toast.failure).toHaveBeenCalledWith({
      title: "Couldn't pause transfer",
      reason: expect.any(Error),
    });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("Resume does NOT toast success on a backend no-op (returns false)", async () => {
    vi.mocked(transferResume).mockResolvedValueOnce(false);
    renderPanel([entry({ id: "t1", state: "paused" })]);
    await act(async () => {
      query("transfer-resume")?.click();
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("Resume isn't available for this transfer");
  });

  it("Retry does NOT toast success on a backend no-op (returns false)", async () => {
    vi.mocked(transferRetry).mockResolvedValueOnce(false);
    renderPanel([entry({ id: "t1", state: "failed" })]);
    await act(async () => {
      query("transfer-retry")?.click();
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("Retry isn't available for this transfer");
  });

  it("Retry surfaces an error toast when the command rejects", async () => {
    vi.mocked(transferRetry).mockRejectedValueOnce(new Error("boom"));
    renderPanel([entry({ id: "t1", state: "failed" })]);
    await act(async () => {
      query("transfer-retry")?.click();
    });
    expect(toast.failure).toHaveBeenCalledWith({
      title: "Couldn't retry transfer",
      reason: expect.any(Error),
    });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("Cancel reports an accurate message when nothing was cancelled (returns false)", async () => {
    vi.mocked(transferCancel).mockResolvedValueOnce(false);
    renderPanel([entry({ id: "t1", state: "active" })]);
    await act(async () => {
      query("transfer-cancel")?.click();
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("Transfer already finished");
  });

  // #3304: SFTP transfers run on the same queue as FTP (PROD-0012) and honour
  // pause/resume/retry, so an SSH-session row shows the same controls as FTP.
  it.each(["ssh", "ftp"])("shows Pause, Resume and Retry for a %s-session transfer", (type) => {
    seedLiveTab(type);
    seed([
      entry({ id: "a", state: "active" }),
      entry({ id: "p", state: "paused" }),
      entry({ id: "f", state: "failed" }),
    ]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    expect(query("transfer-pause")).not.toBeNull();
    expect(query("transfer-resume")).not.toBeNull();
    expect(query("transfer-retry")).not.toBeNull();
    expect(query("transfer-cancel")).not.toBeNull();
  });
});

describe("TransferQueueIndicator (minimized)", () => {
  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState());
    ({ transport, teardown } = installTransferHarness());
    await ensureTransfersSubscribed();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    teardown();
  });

  it("renders nothing when not minimized", () => {
    seed([entry()], false);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueueIndicator />
        </TooltipProvider>
      )
    );
    expect(query("transfer-queue-indicator")).toBeNull();
  });

  it("renders nothing when minimized but the queue is empty", () => {
    seed([], true);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueueIndicator />
        </TooltipProvider>
      )
    );
    expect(query("transfer-queue-indicator")).toBeNull();
  });

  it("shows a live count when minimized and restores the panel on click", async () => {
    seed([entry({ id: "a", state: "active" }), entry({ id: "b", state: "active" })], true);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueueIndicator />
        </TooltipProvider>
      )
    );
    const indicator = query("transfer-queue-indicator");
    expect(indicator).not.toBeNull();
    expect(indicator?.textContent).toContain("2");
    act(() => indicator?.click());
    await flush();
    expect(transport.dispatched).toContainEqual(
      expect.objectContaining({ kind: "transfer.setMinimized", payload: { minimized: false } })
    );
  });

  describe("one transfer summary on screen (#5834)", () => {
    afterEach(() => resetTransferSummaries());

    function renderIndicator() {
      act(() =>
        root.render(
          <TooltipProvider>
            <TransferQueueIndicator />
          </TooltipProvider>
        )
      );
    }

    it("hides while the file browser already summarises every transfer", () => {
      seed([entry({ id: "a", state: "completed" }), entry({ id: "b", state: "completed" })], true);
      renderIndicator();
      expect(query("transfer-queue-indicator")?.textContent).toContain("2 finished");

      let hide: () => void = () => {};
      act(() => {
        hide = showTransferSummary("sess-a");
      });
      expect(query("transfer-queue-indicator")).toBeNull();

      // The summary line goes away (the file browser closed): the count is back.
      act(() => hide());
      expect(query("transfer-queue-indicator")?.textContent).toContain("2 finished");
    });

    it("stays while another session's transfers have no summary on screen", () => {
      act(() => {
        showTransferSummary("sess-a");
      });
      seed(
        [
          entry({ id: "a", state: "completed" }),
          entry({ id: "b", sessionId: "sess-b", state: "active" }),
        ],
        true
      );
      renderIndicator();
      expect(query("transfer-queue-indicator")?.textContent).toContain("1 transferring");
    });
  });
});

describe("countRowsBelow (#6599)", () => {
  function box(top: number, height: number): HTMLElement {
    const el = document.createElement("div");
    el.getBoundingClientRect = () => ({ top, height, bottom: top + height }) as DOMRect;
    return el;
  }

  it("counts the rows that end below the list's visible area", () => {
    // A 132px list from y=100: rows of 30, 52 and 52px (the last one ends at 234).
    const list = box(100, 132);
    list.append(box(100, 30), box(130, 52), box(182, 52));
    expect(countRowsBelow(list)).toBe(1);
  });

  it("is zero when every row fits, and ignores rows with no layout", () => {
    const list = box(100, 132);
    list.append(box(100, 30), box(130, 30), box(0, 0));
    expect(countRowsBelow(list)).toBe(0);
  });
});

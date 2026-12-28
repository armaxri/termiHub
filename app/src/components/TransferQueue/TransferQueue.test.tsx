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

import {
  TransferQueue,
  TRANSFER_PANEL_AUTO_COLLAPSE_MS,
  retryableFailedRows,
  sortTransferRows,
} from "./TransferQueue";
import { TransferQueueIndicator } from "./TransferQueueIndicator";
import { countRowsBelow } from "@/hooks/useRowsBelow";
import { resetTransferSummaries, showTransferSummary } from "./transferSummaryVisibility";
import { TooltipProvider, toast } from "@/components/ui";
import { clearOverrides, getActionAccelerator, setOverride } from "@/services/keybindings";
import { tooltipOf } from "@/test/tooltip";
import { useAppStore } from "@/store/appStore";
import { transferCancel, transferPause, transferResume, transferRetry } from "@/services/api";
import { ensureTransfersSubscribed, currentTransfersView } from "@/store/transfersBridge";
import { seedLayoutState } from "@/test/layoutState";
import type { TransferEntry } from "@/types/transfer";
import type { LeafPanel, TabContent, TerminalTab } from "@/types/terminal";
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

  describe("hosts (#8806)", () => {
    function seedHosts() {
      const sshTab = (id: string, sessionId: string, host: string): TabContent => ({
        id,
        sessionId,
        title: host,
        connectionType: "ssh",
        contentType: "terminal",
        config: { type: "ssh", config: { host, username: "deploy" } },
      });
      useAppStore.setState({
        tabContent: {
          a: sshTab("a", "sess-a", "build"),
          b: sshTab("b", "sess-b", "web"),
        },
      });
    }

    function renderPanel() {
      act(() =>
        root.render(
          <TooltipProvider>
            <TransferQueue />
          </TooltipProvider>
        )
      );
    }

    it("names each row's host when the rows go to different hosts", () => {
      seedHosts();
      seed([
        entry({ id: "t1", sessionId: "sess-a", path: "/srv/data/file.txt" }),
        entry({ id: "t2", sessionId: "sess-b", name: "other.bin", path: "/srv/data/other.bin" }),
      ]);
      renderPanel();
      const hosts = queryAll('[data-testid="transfer-row-host"]').map((h) => h.textContent);
      expect(hosts.sort()).toEqual(["deploy@build (SFTP)", "deploy@web (SFTP)"]);
      expect(query("transfer-queue-host")).toBeNull();
    });

    it("names a single host once, in the header", () => {
      seedHosts();
      seed([
        entry({ id: "t1", sessionId: "sess-a" }),
        entry({ id: "t2", sessionId: "sess-a", name: "other.bin" }),
      ]);
      renderPanel();
      expect(query("transfer-queue-host")?.textContent).toBe("deploy@build (SFTP)");
      expect(container.querySelector(".transfer-queue__host[title]")).toBeNull();
      expect(queryAll('[data-testid="transfer-row-host"]')).toHaveLength(0);
    });

    it("names no host for a session no tab owns", () => {
      seed([entry({ id: "t1", sessionId: "gone" })]);
      renderPanel();
      expect(query("transfer-queue-host")).toBeNull();
      expect(queryAll('[data-testid="transfer-row-host"]')).toHaveLength(0);
    });
  });

  it("is a named Transfers region with its rows as a tree (#6596, #9404)", () => {
    seed([entry({ id: "t1" }), entry({ id: "t2", name: "other.bin" })]);
    renderQueue();
    const panel = query("transfer-queue")!;
    expect(panel.tagName).toBe("SECTION");
    expect(panel.getAttribute("aria-label")).toBe("Transfers");
    const list = query("transfer-queue-list")!;
    // One tab stop with arrow keys, as the sidebar lists (#9404).
    expect(list.getAttribute("role")).toBe("tree");
    const items = Array.from(list.children);
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item.getAttribute("role")).toBe("treeitem");
      expect(item.querySelector('[data-testid="transfer-row"]')).not.toBeNull();
    }
  });

  it("lists the rows that need a look first, then running ones (#6599, #8474)", () => {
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
    expect(names).toEqual(["failed-1", "failed-2", "running", "held", "waiting", "done"]);
  });

  it("lists a pause that waits on credentials with the problems, a user's pause not (#8474)", () => {
    const rows = sortTransferRows([
      entry({ id: "a1", name: "running", state: "active" }),
      entry({ id: "p1", name: "held", state: "paused" }),
      entry({ id: "c1", name: "cancelled", state: "cancelled" }),
      entry({ id: "p2", name: "locked", state: "paused", error: "Needs credentials" }),
      entry({ id: "f1", name: "broken", state: "failed", error: "Permission denied" }),
    ]);
    expect(rows.map((r) => r.name)).toEqual(["locked", "broken", "running", "held", "cancelled"]);
  });

  it("keeps a failed row in view among many queued ones (#8474)", () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      entry({ id: `q${i}`, name: `file-${i}.bin`, state: "queued" })
    );
    seed([...many, entry({ id: "f1", name: "broken.bin", state: "failed", error: "EACCES" })]);
    renderQueue();
    const names = queryAll('[data-testid="transfer-row-name"]').map((el) => el.textContent);
    expect(names[0]).toBe("broken.bin");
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

  it("shows the overall rate and ETA in the footer", () => {
    seed([
      entry({ id: "t1", transferred: 0, totalBytes: 2048 * 10, speedBytesPerSec: 1024 }),
      entry({ id: "t2", transferred: 0, totalBytes: 2048 * 10, speedBytesPerSec: 1024 }),
    ]);
    renderQueue();
    // 40 KB remaining at 2 KB/s → 20 s.
    expect(query("transfer-queue-throughput")?.textContent).toBe("2 KB/s · ~20s left");
    // Explained in the shared tooltip, never a native title (#9874).
    const rate = query("transfer-queue-throughput");
    expect(rate?.hasAttribute("title")).toBe(false);
    expect(tooltipOf(rate)).toBe(
      "Combined rate of the active transfers, and the estimated time until the queue is done"
    );
  });

  it("shows the rate but no ETA when a pending size is unknown", () => {
    seed([
      entry({ id: "t1", speedBytesPerSec: 1024 }),
      entry({ id: "t2", totalBytes: null, percent: null, speedBytesPerSec: 1024 }),
    ]);
    renderQueue();
    expect(query("transfer-queue-throughput")?.textContent).toBe("2 KB/s");
  });

  it("hides the footer throughput when every transfer is paused", () => {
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

  // #8312: one click clears every finished row, not only the completed ones.
  it("Clear finished drops completed, failed and cancelled rows, keeping running ones", async () => {
    seed([
      entry({ id: "done", state: "completed" }),
      entry({ id: "bad", state: "failed" }),
      entry({ id: "stop", state: "cancelled" }),
      entry({ id: "live", state: "active" }),
      entry({ id: "wait", state: "queued" }),
      entry({ id: "held", state: "paused" }),
    ]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    const clear = query("transfer-clear-finished") as HTMLButtonElement;
    expect(clear.textContent).toBe("Clear finished");
    expect(clear.getAttribute("aria-disabled")).toBeNull();
    act(() => clear.click());
    await flush();
    expect(transport.kinds()).toContain("transfer.clearFinished");
    expect(Object.keys(currentTransfersView().queue).sort()).toEqual(["held", "live", "wait"]);
  });

  describe("discarding a large partial (#9200)", () => {
    const MB = 1024 * 1024;
    const inBody = (testId: string) =>
      document.body.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement | null;
    const render = () =>
      act(() =>
        root.render(
          <TooltipProvider>
            <TransferQueue />
          </TooltipProvider>
        )
      );

    it("asks before Remove discards a failed download's large partial", async () => {
      seed([entry({ id: "big", name: "disk.iso", state: "failed", transferred: 312 * MB })]);
      render();
      act(() => (query("transfer-remove") as HTMLButtonElement).click());
      await flush();
      expect(transport.kinds()).not.toContain("transfer.remove");
      expect(Object.keys(currentTransfersView().queue)).toEqual(["big"]);
      expect(document.body.textContent).toContain(
        "“disk.iso” kept 312.0 MB to resume. Removing it discards those bytes"
      );
      act(() => inBody("transfer-discard-partial-confirm")!.click());
      await flush();
      expect(Object.keys(currentTransfersView().queue)).toEqual([]);
    });

    it("keeps the row when the question is cancelled", async () => {
      seed([entry({ id: "big", state: "failed", transferred: 200 * MB })]);
      render();
      act(() => (query("transfer-remove") as HTMLButtonElement).click());
      await flush();
      act(() => inBody("transfer-discard-partial-cancel")!.click());
      await flush();
      expect(inBody("transfer-discard-partial-confirm")).toBeNull();
      expect(Object.keys(currentTransfersView().queue)).toEqual(["big"]);
    });

    it("removes a small partial, an upload or a finished row at once", async () => {
      for (const row of [
        entry({ id: "small", state: "failed", transferred: 99 * MB }),
        entry({ id: "up", state: "failed", direction: "upload", transferred: 500 * MB }),
        entry({ id: "done", state: "completed", transferred: 500 * MB }),
      ]) {
        seed([row]);
        render();
        act(() => (query("transfer-remove") as HTMLButtonElement).click());
        await flush();
        expect(inBody("transfer-discard-partial-confirm")).toBeNull();
        expect(Object.keys(currentTransfersView().queue)).toEqual([]);
      }
    });

    it("asks before Clear finished discards large partials", async () => {
      seed([
        entry({ id: "a", state: "failed", transferred: 150 * MB }),
        entry({ id: "b", state: "failed", transferred: 250 * MB }),
        entry({ id: "done", state: "completed" }),
      ]);
      render();
      act(() => (query("transfer-clear-finished") as HTMLButtonElement).click());
      await flush();
      expect(transport.kinds()).not.toContain("transfer.clearFinished");
      expect(document.body.textContent).toContain(
        "2 failed downloads kept 400.0 MB to resume. Clearing them discards those bytes"
      );
      act(() => inBody("transfer-discard-partial-confirm")!.click());
      await flush();
      expect(transport.kinds()).toContain("transfer.clearFinished");
      expect(Object.keys(currentTransfersView().queue)).toEqual([]);
    });
  });

  it("enables Clear finished for failed rows alone, and disables it with none finished", () => {
    seed([entry({ id: "bad", state: "failed" })]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    expect(query("transfer-clear-finished")?.getAttribute("aria-disabled")).toBeNull();
    seed([entry({ id: "live", state: "active" })]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    // Off with a reason, still focusable (#9404).
    const clear = query("transfer-clear-finished") as HTMLButtonElement;
    expect(clear.getAttribute("aria-disabled")).toBe("true");
    expect(clear.disabled).toBe(false);
  });

  // #8312: three failed rows retry in one click.
  it("Retry failed retries every failed row in one click", async () => {
    seed([
      entry({ id: "f1", state: "failed" }),
      entry({ id: "f2", state: "failed" }),
      entry({ id: "f3", state: "failed" }),
      entry({ id: "stop", state: "cancelled" }),
      entry({ id: "done", state: "completed" }),
    ]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    const retry = query("transfer-retry-failed");
    expect(retry?.textContent).toBe("Retry failed (3)");
    await act(async () => {
      retry?.click();
    });
    await flush();
    expect(transferRetry).toHaveBeenCalledTimes(3);
    for (const id of ["f1", "f2", "f3"]) expect(transferRetry).toHaveBeenCalledWith(id);
    expect(toast.failure).not.toHaveBeenCalled();
  });

  it("reports retries that fail in one toast", async () => {
    vi.mocked(transferRetry).mockRejectedValueOnce(new Error("session gone"));
    seed([entry({ id: "f1", state: "failed" }), entry({ id: "f2", state: "failed" })]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    await act(async () => {
      query("transfer-retry-failed")?.click();
    });
    await flush();
    expect(toast.failure).toHaveBeenCalledTimes(1);
    expect(toast.failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't retry 1 transfer" })
    );
  });

  // #8393: a row that says "Retry won't help" is neither retried nor counted.
  it("Retry failed skips and does not count rows Retry won't fix", async () => {
    seed([
      entry({ id: "f1", state: "failed", error: "Connection reset by peer" }),
      entry({ id: "f2", state: "failed", error: "Permission denied (os error 13)" }),
      entry({ id: "f3", state: "failed", error: "Timed out" }),
    ]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    const retry = query("transfer-retry-failed");
    expect(retry?.textContent).toBe("Retry failed (2)");
    await act(async () => {
      retry?.click();
    });
    await flush();
    expect(transferRetry).toHaveBeenCalledTimes(2);
    expect(transferRetry).toHaveBeenCalledWith("f1");
    expect(transferRetry).toHaveBeenCalledWith("f3");
    expect(transferRetry).not.toHaveBeenCalledWith("f2");
  });

  it("hides Retry failed when no failed row can be fixed by a retry", () => {
    seed([
      entry({ id: "f1", state: "failed", error: "Permission denied" }),
      entry({ id: "f2", state: "failed", error: "No space left on device" }),
    ]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    expect(query("transfer-retry-failed")).toBeNull();
  });

  it("retryableFailedRows keeps only failed rows without a permanent hint", () => {
    const rows = retryableFailedRows([
      entry({ id: "a", state: "failed", error: "Connection reset" }),
      entry({ id: "b", state: "failed", error: "EACCES" }),
      entry({ id: "c", state: "failed" }),
      entry({ id: "d", state: "cancelled", error: "Permission denied" }),
      entry({ id: "e", state: "active" }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(["a", "c"]);
  });

  it("offers Retry failed only once two or more transfers failed", () => {
    seed([entry({ id: "f1", state: "failed" }), entry({ id: "stop", state: "cancelled" })]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    // One failed row: its own Retry is the one control.
    expect(query("transfer-retry-failed")).toBeNull();
  });

  // #8310: the header names failed transfers with the failure glyph.
  it("marks the header's failed count with the failure glyph", () => {
    seed([entry({ id: "a", state: "active" }), entry({ id: "f", state: "failed" })]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    const summary = query("transfer-queue-summary");
    expect(summary?.textContent).toBe("1 transferring · 1 failed");
    const failed = summary?.querySelector('[data-testid="transfer-summary-failed"]');
    expect(failed?.textContent).toBe("1 failed");
    expect(failed?.querySelector("svg.ui-meaning-tone--failure")).not.toBeNull();
  });

  // #9405: the header uses the same counts and words as the short summaries.
  it("names a link-waiting transfer apart from the running one, in amber", () => {
    seed([
      entry({ id: "a", state: "active" }),
      entry({ id: "w", state: "paused", error: "Connection lost", errorCode: "connection_lost" }),
    ]);
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      )
    );
    const summary = query("transfer-queue-summary");
    expect(summary?.textContent).toBe("1 transferring · 1 waiting for reconnect");
    const waiting = summary?.querySelector('[data-testid="transfer-summary-warning"]');
    expect(waiting?.querySelector("svg.ui-meaning-tone--warning")).not.toBeNull();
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

  // #5625: with nothing left to cancel, "Cancel all" is noise.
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
    // #8393: Cancel all draws the stop square, like the row's Cancel.
    expect(query("transfer-cancel-all")?.querySelector("svg.lucide-stop")).not.toBeNull();
  });

  // #5625: the panel gets out of the way once its work is done. It
  // collapses into the status-bar indicator a moment after every transfer has
  // completed, and comes back by itself when a new transfer starts.
  describe("auto-collapse", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("is a named Transfers region with its rows as a tree (#6596, #9404)", () => {
      seed([entry({ id: "t1" }), entry({ id: "t2", name: "other.bin" })]);
      renderQueue();
      const panel = query("transfer-queue")!;
      expect(panel.tagName).toBe("SECTION");
      expect(panel.getAttribute("aria-label")).toBe("Transfers");
      const list = query("transfer-queue-list")!;
      // One tab stop with arrow keys, as the sidebar lists (#9404).
      expect(list.getAttribute("role")).toBe("tree");
      const items = Array.from(list.children);
      expect(items).toHaveLength(2);
      for (const item of items) {
        expect(item.getAttribute("role")).toBe("treeitem");
        expect(item.querySelector('[data-testid="transfer-row"]')).not.toBeNull();
      }
    });

    it("lists the rows that need a look first, then running ones (#6599, #8474)", () => {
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
      expect(names).toEqual(["failed-1", "failed-2", "running", "held", "waiting", "done"]);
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

  // Honest controls: the per-row actions must reflect
  // the real backend outcome — success only on a true state change, an accurate
  // message on a silent no-op, and an error toast on a rejection.
  function renderPanel(entries: TransferEntry[]) {
    // An SSH (SFTP) session: its queued transfers support Pause/Resume/Retry
    // (#3304), so the honest-control tests run against it.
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

  // #3304: SFTP transfers run on the same queue as FTP and honour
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

  // #8310: a failure never reads as "finished" or hides behind the running count.
  describe("failed transfers in the minimized item (#8310)", () => {
    function renderIndicator() {
      act(() =>
        root.render(
          <TooltipProvider>
            <TransferQueueIndicator />
          </TooltipProvider>
        )
      );
    }

    it("names failed transfers beside the running count, with the failure glyph", () => {
      seed(
        [
          entry({ id: "a", state: "active" }),
          entry({ id: "f1", state: "failed" }),
          entry({ id: "f2", state: "failed" }),
        ],
        true
      );
      renderIndicator();
      const indicator = query("transfer-queue-indicator");
      expect(indicator?.textContent).toContain("1 transferring · 2 failed");
      expect(indicator?.getAttribute("aria-label")).toBe("Show transfers (2 failed)");
      const failed = indicator?.querySelector('[data-testid="transfer-summary-failed"]');
      expect(failed?.querySelector("svg.ui-meaning-tone--failure")).not.toBeNull();
    });

    it("shows a key bound to Show transfers in its tooltip (#9777)", () => {
      seed([entry({ id: "f1", state: "failed" })], true);
      setOverride("show-transfers", { key: "k", ctrl: true, alt: true, shift: true });
      try {
        renderIndicator();
        const indicator = query("transfer-queue-indicator");
        expect(tooltipOf(indicator)).toBe(
          `Show transfers (1 failed) (${getActionAccelerator("show-transfers")})`
        );
        expect(indicator?.getAttribute("aria-label")).toBe("Show transfers (1 failed)");
      } finally {
        clearOverrides();
      }
    });

    it("never says 'done' alone when transfers failed", () => {
      seed(
        [
          entry({ id: "d", state: "completed" }),
          entry({ id: "f1", state: "failed" }),
          entry({ id: "f2", state: "failed" }),
        ],
        true
      );
      renderIndicator();
      expect(query("transfer-queue-indicator")?.textContent).toContain("1 done · 2 failed");
    });

    it("says only what failed when every transfer failed", () => {
      seed([entry({ id: "f1", state: "failed" })], true);
      renderIndicator();
      const text = query("transfer-queue-indicator")?.textContent ?? "";
      expect(text).toContain("1 failed");
      expect(text).not.toContain("done");
    });

    it("keeps the plain tooltip and no failure glyph when nothing failed", () => {
      seed([entry({ id: "a", state: "active" })], true);
      renderIndicator();
      const indicator = query("transfer-queue-indicator");
      expect(indicator?.getAttribute("aria-label")).toBe("Show transfers");
      expect(indicator?.querySelector('[data-testid="transfer-summary-failed"]')).toBeNull();
    });

    // #9405: a paused or link-waiting transfer is never "transferring".
    it("names paused and link-waiting transfers apart, the waiting ones amber", () => {
      seed(
        [
          entry({ id: "a", state: "active" }),
          entry({
            id: "w",
            state: "paused",
            error: "Connection lost",
            errorCode: "connection_lost",
          }),
        ],
        true
      );
      renderIndicator();
      const indicator = query("transfer-queue-indicator");
      expect(indicator?.textContent).toContain("1 transferring · 1 waiting for reconnect");
      expect(indicator?.textContent).not.toContain("2 transferring");
      const waiting = indicator?.querySelector('[data-testid="transfer-summary-warning"]');
      expect(waiting?.textContent).toBe("1 waiting for reconnect");
      expect(waiting?.querySelector("svg.ui-meaning-tone--warning")).not.toBeNull();
    });

    it("says 'paused' when the user paused everything", () => {
      seed([entry({ id: "a", state: "paused" }), entry({ id: "b", state: "paused" })], true);
      renderIndicator();
      const text = query("transfer-queue-indicator")?.textContent ?? "";
      expect(text).toContain("2 paused");
      expect(text).not.toContain("transferring");
    });
  });

  describe("the host in the minimized item (#8810)", () => {
    const sshTab = (id: string, sessionId: string, host: string): TabContent => ({
      id,
      sessionId,
      title: host,
      connectionType: "ssh",
      contentType: "terminal",
      config: { type: "ssh", config: { host, username: "deploy" } },
    });

    function renderIndicator() {
      act(() =>
        root.render(
          <TooltipProvider>
            <TransferQueueIndicator />
          </TooltipProvider>
        )
      );
    }

    it("names the host when every transfer is on one server", () => {
      useAppStore.setState({ tabContent: { a: sshTab("a", "sess-a", "build") } });
      seed([entry({ id: "a", state: "active" }), entry({ id: "f", state: "failed" })], true);
      renderIndicator();
      expect(query("transfer-queue-indicator")?.getAttribute("aria-label")).toBe(
        "Show transfers with deploy@build (SFTP) (1 failed)"
      );
    });

    it("names no host when the transfers are on different servers", () => {
      useAppStore.setState({
        tabContent: { a: sshTab("a", "sess-a", "build"), b: sshTab("b", "sess-b", "web") },
      });
      seed(
        [
          entry({ id: "a", state: "active" }),
          entry({ id: "b", sessionId: "sess-b", state: "active" }),
        ],
        true
      );
      renderIndicator();
      expect(query("transfer-queue-indicator")?.getAttribute("aria-label")).toBe("Show transfers");
    });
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
      expect(query("transfer-queue-indicator")?.textContent).toContain("2 done");

      let hide: () => void = () => {};
      act(() => {
        hide = showTransferSummary("sess-a");
      });
      expect(query("transfer-queue-indicator")).toBeNull();

      // The summary line goes away (the file browser closed): the count is back.
      act(() => hide());
      expect(query("transfer-queue-indicator")?.textContent).toContain("2 done");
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

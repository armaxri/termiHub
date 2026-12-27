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

import { TransferQueue } from "./TransferQueue";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { transferCancel, transferPause, transferRetry } from "@/services/api";
import { ensureTransfersSubscribed } from "@/store/transfersBridge";
import type { TransferEntry } from "@/types/transfer";
import {
  fakeTransferEntry,
  installTransferHarness,
  transfersView,
  type FakeTransferTransport,
} from "@/test/transferHarness";

/**
 * Folder copies in the Transfers panel (#9133): one folder row per copy,
 * its files collapsed beneath it, group controls that touch only its files,
 * and the first failure on the folder row.
 */

const group = { id: "g1", name: "site", destination: "/srv/site" };

function file(id: string, overrides: Partial<TransferEntry> = {}): TransferEntry {
  return fakeTransferEntry(id, {
    sessionId: "sess-a",
    name: `${id}.html`,
    path: `/srv/site/${id}.html`,
    group,
    ...overrides,
  });
}

let container: HTMLDivElement;
let root: Root;
let transport: FakeTransferTransport;
let teardown: () => void;

function render(entries: TransferEntry[]) {
  transport.seed(transfersView(entries));
  act(() =>
    root.render(
      <TooltipProvider>
        <TransferQueue />
      </TooltipProvider>
    )
  );
}

const query = (testId: string) => container.querySelector(`[data-testid="${testId}"]`);
const rows = () => Array.from(container.querySelectorAll('[data-testid="transfer-row"]'));
const folderRow = () => query("transfer-folder")!.querySelector('[data-testid="transfer-row"]')!;

describe("folder copies in the Transfers panel (#9133)", () => {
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

  it("shows a folder copy as one collapsed folder row with its file count", () => {
    render([
      file("a", { state: "completed", transferred: 100, totalBytes: 100, percent: 100 }),
      file("b", { state: "active", transferred: 50, totalBytes: 100, percent: 50 }),
      file("c", { state: "queued", transferred: 0, totalBytes: 200, percent: null }),
      fakeTransferEntry("solo", { sessionId: "sess-a", name: "solo.bin" }),
    ]);
    expect(rows()).toHaveLength(2);
    expect(folderRow().querySelector('[data-testid="transfer-row-name"]')?.textContent).toBe(
      "site"
    );
    expect(folderRow().querySelector('[data-testid="transfer-row-status"]')?.textContent).toBe(
      "1 of 3 files"
    );
    expect(folderRow().querySelector('[data-testid="transfer-row-bytes"]')?.textContent).toContain(
      "150"
    );
    expect(query("transfer-queue-summary")?.textContent).toBe("2 transferring");
    expect(query("transfer-folder-files")).toBeNull();
  });

  it("opens and closes the file rows beneath the folder row", () => {
    render([file("a"), file("b")]);
    const toggle = query("transfer-folder-toggle") as HTMLButtonElement;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      query("transfer-folder-files")?.querySelectorAll('[data-testid="transfer-row"]')
    ).toHaveLength(2);
    expect(toggle.getAttribute("aria-controls")).toBe(query("transfer-folder-files")?.id);
    act(() => toggle.click());
    expect(query("transfer-folder-files")).toBeNull();
  });

  it("cancels only the folder's unfinished files; other transfers keep running", async () => {
    render([
      file("a", { state: "completed" }),
      file("b", { state: "active" }),
      file("c", { state: "queued" }),
      fakeTransferEntry("solo", { sessionId: "sess-a", state: "active" }),
    ]);
    await act(async () => {
      (folderRow().querySelector('[data-testid="transfer-cancel"]') as HTMLButtonElement).click();
    });
    expect(
      vi
        .mocked(transferCancel)
        .mock.calls.map(([id]) => id)
        .sort()
    ).toEqual(["b", "c"]);
  });

  it("pauses only the folder's running files", async () => {
    render([file("a", { state: "active" }), fakeTransferEntry("solo", { state: "active" })]);
    await act(async () => {
      (folderRow().querySelector('[data-testid="transfer-pause"]') as HTMLButtonElement).click();
    });
    expect(vi.mocked(transferPause).mock.calls).toEqual([["a"]]);
  });

  it("names the first failure on the folder row and retries the folder's failed files", async () => {
    render([
      file("a", { state: "completed" }),
      file("b", { state: "failed", name: "config.yml", error: "connection reset", updatedAt: 5 }),
      fakeTransferEntry("solo", { state: "failed", error: "connection reset" }),
    ]);
    const reason = folderRow().querySelector('[data-testid="transfer-row-reason"]');
    expect(reason?.textContent).toMatch(/^1 file failed\. .*/);
    expect(reason?.textContent).toContain("connection reset");
    expect(folderRow().querySelector('[data-testid="transfer-row-status"]')?.textContent).toBe(
      "1 of 2 files"
    );
    await act(async () => {
      (folderRow().querySelector('[data-testid="transfer-retry"]') as HTMLButtonElement).click();
    });
    expect(vi.mocked(transferRetry).mock.calls).toEqual([["b"]]);
  });

  it("removes every file of a failed folder copy, so each lets go of its partial (#9135)", async () => {
    const removeTransfer = vi.fn();
    useAppStore.setState({ removeTransfer });
    render([
      file("a", { state: "completed", direction: "download" }),
      file("b", { state: "failed", direction: "download", transferred: 4096, error: "reset" }),
      fakeTransferEntry("solo", { state: "failed", error: "reset" }),
    ]);
    expect(folderRow().textContent).toContain("Remove discards it");
    await act(async () => {
      (folderRow().querySelector('[data-testid="transfer-remove"]') as HTMLButtonElement).click();
    });
    expect(removeTransfer.mock.calls.map(([id]) => id).sort()).toEqual(["a", "b"]);
  });

  it("asks before Remove discards a large partial among the folder's files (#9200)", async () => {
    const MB = 1024 * 1024;
    const removeTransfer = vi.fn();
    useAppStore.setState({ removeTransfer });
    render([
      file("a", { state: "completed", direction: "download" }),
      file("b", { state: "failed", direction: "download", transferred: 150 * MB, error: "reset" }),
      file("c", { state: "failed", direction: "download", transferred: 50 * MB, error: "reset" }),
    ]);
    await act(async () => {
      (folderRow().querySelector('[data-testid="transfer-remove"]') as HTMLButtonElement).click();
    });
    expect(removeTransfer).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(
      "“site” kept 150.0 MB to resume. Removing it discards those bytes"
    );
    await act(async () => {
      (
        document.body.querySelector(
          '[data-testid="transfer-discard-partial-confirm"]'
        ) as HTMLButtonElement
      ).click();
    });
    expect(removeTransfer.mock.calls.map(([id]) => id).sort()).toEqual(["a", "b", "c"]);
  });
});

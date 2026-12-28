import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// A settable callback the mocked `onTransferProgress` hands the event stream to,
// so tests can drive terminal `transfer-progress` phases directly.
let emit: ((progress: TransferProgress) => void) | undefined;
// A settable callback the mocked `onSessionOwnershipChanged` hands the ownership
// push-event to, so a test can fire it directly (#1985).
let emitOwnership: (() => void) | undefined;
const unlisten = vi.fn();
// Resolvers for the two listener-registration promises. The real
// `onTransferProgress` / `onSessionOwnershipChanged` resolve their unlisten fn
// asynchronously; deferring resolution here lets a test control the exact moment
// registration completes — in particular, unmounting *before* it resolves, to
// reproduce the leak where the async `setup()` had not yet assigned its
// unlisten handles when the effect tore down.
let resolveTransferReg: (() => void) | undefined;
let resolveOwnershipReg: (() => void) | undefined;

vi.mock("@/services/events", () => ({
  onTransferProgress: vi.fn((cb: (progress: TransferProgress) => void) => {
    emit = cb;
    return new Promise<() => void>((resolve) => {
      resolveTransferReg = () => resolve(unlisten);
    });
  }),
  onSessionOwnershipChanged: vi.fn((cb: () => void) => {
    emitOwnership = cb;
    return new Promise<() => void>((resolve) => {
      resolveOwnershipReg = () => resolve(unlisten);
    });
  }),
}));

// The authoritative transfers view the toast reads a download's destination
// from (#5834); a test sets the rows it needs.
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
    promise: vi.fn(),
    dismiss: vi.fn((_id?: unknown) => undefined),
  },
}));

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { useTransferEvents } from "./useTransferEvents";
import {
  claimBatchTransfers,
  openBatchWindow,
  resetBatchTransfersForTest,
} from "./batchTransferToasts";
import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";
import {
  resetTransferSummaries,
  showTransferSummary,
} from "@/components/TransferQueue/transferSummaryVisibility";
import { transferRetry, type TransferProgress } from "@/services/api";
import { fileManagerActionLabel } from "@/utils/platform";

// The global `invoke` stub (app/src/test/setup.ts) resolves `undefined`, but the
// backend's session-ownership map is never undefined: stub it as the real
// empty map so `refreshSessionOwners` sees a faithful value (#4520).
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  listSessionOwners: vi.fn(() => Promise.resolve({})),
  transferRetry: vi.fn(() => Promise.resolve(true)),
}));

function progress(overrides: Partial<TransferProgress> = {}): TransferProgress {
  return {
    transferId: "t1",
    sessionId: "sess-a",
    direction: "download",
    fileName: "file.txt",
    transferred: 0,
    total: 100,
    phase: "transferring",
    ...overrides,
  };
}

describe("useTransferEvents — terminal-phase toasts (D2, #1286)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    emit = undefined;
    emitOwnership = undefined;
    resolveTransferReg = undefined;
    resolveOwnershipReg = undefined;
    resetTransferSummaries();
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  // Resolve both listener-registration promises and flush the resulting
  // microtasks, so the hook has its unlisten handles in hand.
  async function resolveRegistrations(): Promise<void> {
    await act(async () => {
      resolveTransferReg?.();
      resolveOwnershipReg?.();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  async function mountHook(): Promise<void> {
    function Harness() {
      useTransferEvents();
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    // The subscription is set up asynchronously inside an effect.
    await resolveRegistrations();
  }

  it("shows exactly one success toast on a completed download", async () => {
    await mountHook();

    act(() => {
      emit!(progress({ direction: "download" }));
      emit!(progress({ transferred: 100, phase: "done" }));
    });

    expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.success).mock.calls[0][0]).toContain("Downloaded");
    expect(vi.mocked(toast.success).mock.calls[0][0]).toContain("file.txt");
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
  });

  it("stays quiet on success while the session's transfer summary is on screen (#5859)", async () => {
    await mountHook();
    const hide = showTransferSummary("sess-a");

    act(() => {
      emit!(progress({ phase: "done" }));
      // A transfer on another session still toasts.
      emit!(progress({ transferId: "t2", sessionId: "sess-b", phase: "done" }));
    });
    expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.success).mock.calls[0][0]).toContain("file.txt");

    // A failure toasts even with the summary showing.
    act(() => emit!(progress({ transferId: "t3", phase: "error", message: "EIO" })));
    expect(vi.mocked(toast.failure)).toHaveBeenCalledTimes(1);

    // Once the summary is gone, the toast is back.
    hide();
    act(() => emit!(progress({ transferId: "t4", phase: "done" })));
    expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(2);
  });

  it("offers to reveal a finished download whose destination is known (#5834)", async () => {
    await mountHook();
    transfersQueue.rows = {
      t1: { id: "t1", localPath: "/Users/me/Downloads/file.txt" },
      t2: { id: "t2" },
    };

    act(() => {
      emit!(progress({ phase: "done" }));
      // No recorded destination (a drag-out staging copy): no link.
      emit!(progress({ transferId: "t2", phase: "done" }));
      // An upload never offers it.
      emit!(progress({ transferId: "t1", direction: "upload", phase: "done" }));
    });
    transfersQueue.rows = {};

    const calls = vi.mocked(toast.success).mock.calls;
    expect(calls).toHaveLength(3);
    const first = calls[0][1] as { link?: { label: string } };
    expect(first.link?.label).toBe(fileManagerActionLabel());
    expect((calls[1][1] as { link?: unknown }).link).toBeUndefined();
    expect((calls[2][1] as { link?: unknown }).link).toBeUndefined();
  });

  it("tags the terminal toasts with test ids a system test can find (#4128)", async () => {
    await mountHook();

    act(() => {
      emit!(progress({ phase: "done" }));
      emit!(progress({ phase: "error", message: "EIO" }));
    });

    expect(vi.mocked(toast.success).mock.calls[0][1]).toEqual({
      testId: "transfer-done-toast",
    });
    expect(vi.mocked(toast.failure).mock.calls[0][0]).toMatchObject({
      testId: "transfer-error-toast",
      retryTestId: "transfer-error-toast-retry",
    });
  });

  it("refreshes the ownership map on a session-ownership-changed event, debounced (#1985)", async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ refreshSessionOwners: refresh });
    await mountHook();
    // Drain the on-mount seed call and any debounce pending from earlier tests.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    refresh.mockClear();

    // The backend pushed an ownership change → the hook refreshes (debounced).
    act(() => {
      emitOwnership!();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("labels an uploaded file with 'Uploaded'", async () => {
    await mountHook();

    act(() => {
      emit!(progress({ direction: "upload", fileName: "report.pdf", phase: "done" }));
    });

    expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.success).mock.calls[0][0]).toContain("Uploaded");
    expect(vi.mocked(toast.success).mock.calls[0][0]).toContain("report.pdf");
  });

  it("leaves a graphical upload batch's files to its summary toast (#4348)", async () => {
    resetBatchTransfersForTest();
    await mountHook();
    // Settles while the batch is still being queued (ids not known yet).
    const close = openBatchWindow("rd-1");
    act(() => {
      emit!(
        progress({ transferId: "fast", sessionId: "rd-1", direction: "upload", phase: "done" })
      );
    });
    claimBatchTransfers(["a", "b"]);
    close();
    act(() => {
      emit!(progress({ transferId: "a", sessionId: "rd-1", direction: "upload", phase: "done" }));
      emit!(progress({ transferId: "b", sessionId: "rd-1", direction: "upload", phase: "error" }));
    });
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.failure)).not.toHaveBeenCalled();

    // Other transfers — and the same session once the batch is queued — still toast.
    act(() => {
      emit!(progress({ transferId: "c", sessionId: "rd-1", direction: "upload", phase: "done" }));
      emit!(progress({ transferId: "d", sessionId: "sess-a", direction: "upload", phase: "done" }));
    });
    expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(2);
  });

  it("labels a queued local copy with 'Copied' / 'Copy' (#3567)", async () => {
    await mountHook();

    act(() => {
      emit!(progress({ sessionId: "local", fileName: "disk.img", phase: "done" }));
      emit!(progress({ sessionId: "local", fileName: "disk.img", phase: "error", message: "EIO" }));
    });

    expect(vi.mocked(toast.success).mock.calls[0][0]).toBe("Copied disk.img");
    expect(vi.mocked(toast.failure).mock.calls[0][0]).toMatchObject({
      title: "Couldn't copy \u201cdisk.img\u201d",
      reason: "EIO",
    });
  });

  it("shows one failure toast, the event message as its reason, never in the title (#7098)", async () => {
    await mountHook();

    act(() => {
      emit!(progress({ phase: "error", message: "permission denied" }));
    });

    expect(vi.mocked(toast.failure)).toHaveBeenCalledTimes(1);
    const failure = vi.mocked(toast.failure).mock.calls[0][0] as { title: string; reason: unknown };
    expect(failure.title).toBe("Couldn't download \u201cfile.txt\u201d");
    expect(failure.reason).toBe("permission denied");
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
  });

  it("names an upload in the title and shows no reason when the event carries none", async () => {
    await mountHook();

    act(() => {
      emit!(progress({ direction: "upload", phase: "error" }));
    });

    expect(vi.mocked(toast.failure)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.failure).mock.calls[0][0]).toMatchObject({
      title: "Couldn't upload \u201cfile.txt\u201d",
      reason: undefined,
    });
  });

  it("names the host in the failure title, as the Transfers row does (#8810)", async () => {
    useAppStore.setState({
      tabContent: {
        a: {
          id: "a",
          sessionId: "sess-a",
          title: "build",
          connectionType: "ssh",
          contentType: "terminal",
          config: { type: "ssh", config: { host: "build", username: "deploy" } },
        },
      } as unknown as ReturnType<typeof useAppStore.getState>["tabContent"],
    });
    await mountHook();

    act(() => {
      emit!(progress({ direction: "upload", fileName: "x", phase: "error" }));
      emit!(progress({ transferId: "t2", fileName: "y", phase: "error" }));
      emit!(progress({ transferId: "t3", sessionId: "gone", fileName: "z", phase: "error" }));
    });

    const titles = vi
      .mocked(toast.failure)
      .mock.calls.map((c) => (c[0] as { title: string }).title);
    expect(titles).toEqual([
      "Couldn't upload \u201cx\u201d to deploy@build (SFTP)",
      "Couldn't download \u201cy\u201d from deploy@build (SFTP)",
      "Couldn't download \u201cz\u201d",
    ]);
  });

  it("retries the failed transfer from the toast's Retry (#7098)", async () => {
    await mountHook();

    act(() => {
      emit!(progress({ transferId: "t9", phase: "error", message: "EIO" }));
    });
    const { retry } = vi.mocked(toast.failure).mock.calls[0][0] as { retry?: () => void };
    await act(async () => {
      retry?.();
    });

    expect(vi.mocked(transferRetry)).toHaveBeenCalledWith("t9");
    expect(vi.mocked(toast.info)).not.toHaveBeenCalled();
  });

  it("offers Retry and Show transfers for a cause Retry may fix (#9743)", async () => {
    await mountHook();

    act(() => {
      emit!(progress({ phase: "error", message: "link dropped", code: "connection_lost" }));
    });

    const failure = vi.mocked(toast.failure).mock.calls[0][0] as {
      retry?: () => void;
      next?: string;
      action?: unknown;
      link?: { label: string; testId?: string };
    };
    expect(failure.retry).toBeTypeOf("function");
    expect(failure.next).toBeUndefined();
    expect(failure.action).toBeUndefined();
    expect(failure.link).toMatchObject({
      label: "Show transfers",
      testId: "transfer-error-toast-show",
    });
  });

  it("offers no Retry the row says won't help, and shows its hint (#9743)", async () => {
    await mountHook();

    act(() => {
      emit!(progress({ phase: "error", message: "os error 13", code: "permission_denied" }));
    });

    const failure = vi.mocked(toast.failure).mock.calls[0][0] as {
      retry?: () => void;
      next?: string;
      action?: { label: string; testId?: string };
      link?: unknown;
    };
    expect(failure.retry).toBeUndefined();
    expect(failure.next).toBe("Retry won't help until the permissions allow it.");
    expect(failure.action).toMatchObject({
      label: "Show transfers",
      testId: "transfer-error-toast-show",
    });
    expect(failure.link).toBeUndefined();
  });

  it("says so when the toast's Retry finds nothing to retry", async () => {
    vi.mocked(transferRetry).mockResolvedValueOnce(false);
    await mountHook();

    act(() => {
      emit!(progress({ transferId: "t9", phase: "error", message: "EIO" }));
    });
    const { retry } = vi.mocked(toast.failure).mock.calls[0][0] as { retry?: () => void };
    await act(async () => {
      retry?.();
    });

    expect(vi.mocked(toast.info)).toHaveBeenCalledWith("Retry isn't available for this transfer");
  });

  it("stays quiet on a user-initiated cancel (no success/error toast)", async () => {
    await mountHook();

    act(() => {
      emit!(progress({ phase: "cancelled" }));
    });

    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.failure)).not.toHaveBeenCalled();
  });

  it("does not toast on intermediate transferring updates", async () => {
    await mountHook();

    act(() => {
      emit!(progress({ transferred: 25 }));
      emit!(progress({ transferred: 50 }));
    });

    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.failure)).not.toHaveBeenCalled();
  });

  it("writes no transfer rows into the store: the region is authoritative (#9440)", async () => {
    await mountHook();

    act(() => {
      emit!(progress());
      emit!(progress({ phase: "done" }));
    });

    expect(useAppStore.getState()).not.toHaveProperty("transfers");
  });
});

describe("useTransferEvents — registration/cleanup lifecycle", () => {
  function Harness() {
    useTransferEvents();
    return null;
  }

  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    emit = undefined;
    emitOwnership = undefined;
    resolveTransferReg = undefined;
    resolveOwnershipReg = undefined;
    vi.clearAllMocks();
  });

  it("unlistens listeners that register after the effect has already torn down (leak guard)", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    // Mount the hook, but do NOT resolve the registration promises yet: this
    // mimics `setup()`'s awaits still being in flight.
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    // Registration has not completed, so no unlisten handle exists yet.
    expect(unlisten).not.toHaveBeenCalled();

    // Tear the effect down before the awaits resolve.
    await act(async () => {
      root.unmount();
    });

    // Now the two registrations resolve — late, after teardown. Each must be
    // immediately unlistened so the listeners do not leak past the hook's life.
    await act(async () => {
      resolveTransferReg?.();
      resolveOwnershipReg?.();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(unlisten).toHaveBeenCalledTimes(2);

    container.remove();
  });

  it("clears the pending owners-refresh timer on unmount so it cannot fire afterwards", async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ refreshSessionOwners: refresh });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(Harness));
    });
    await act(async () => {
      resolveTransferReg?.();
      resolveOwnershipReg?.();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Drain the on-mount seed refresh and any debounce pending from earlier work.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    refresh.mockClear();

    // Schedule a coalesced refresh, then unmount before the debounce window
    // (150ms) elapses — the timer is still pending at teardown.
    act(() => {
      emitOwnership!();
    });
    await act(async () => {
      root.unmount();
    });

    // Let well over the debounce window pass. The pending refresh must NOT fire
    // after the hook has unmounted.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });

    expect(refresh).not.toHaveBeenCalled();

    container.remove();
  });
});

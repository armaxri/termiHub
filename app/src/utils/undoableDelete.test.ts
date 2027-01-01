import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ToastOptions } from "@/components/ui";
import { dropPendingDeletes } from "@/utils/pendingDeleteDrops";

const toastInfo = vi.fn((_message: string, _opts?: ToastOptions) => "t");
vi.mock("@/components/ui", () => ({
  toast: { info: (m: string, o?: ToastOptions) => toastInfo(m, o) },
}));

import {
  FLUSH_TIMEOUT_MS,
  UNDO_WINDOW_MS,
  deferDelete,
  flushPendingDeletes,
  isDeleteUndone,
  showUndoToast,
} from "./undoableDelete";

describe("undoableDelete (#5158)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    toastInfo.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it("shows a 10 s info toast whose Undo runs once", () => {
    const onUndo = vi.fn();
    showUndoToast("Deleted x", { onUndo, id: "loading-1", testId: "tid" });
    const opts = toastInfo.mock.calls[0][1]!;
    expect(opts).toMatchObject({ id: "loading-1", duration: UNDO_WINDOW_MS, testId: "tid" });
    expect(opts.action?.label).toBe("Undo");
    expect(opts.action?.testId).toBe("tid-undo");
    opts.action!.onClick();
    opts.action!.onClick();
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it("puts a navigation next to Undo in the link, never the decline slot (#9110)", () => {
    const onShow = vi.fn();
    showUndoToast("Imported 2", {
      onUndo: vi.fn(),
      testId: "tid",
      undoTestId: "own-undo",
      link: { label: "Show", onClick: onShow, testId: "tid-show" },
    });
    const opts = toastInfo.mock.calls[0][1]!;
    expect(opts.cancel).toBeUndefined();
    expect(opts.link).toMatchObject({ label: "Show", testId: "tid-show" });
    expect(opts.action?.testId).toBe("own-undo");
  });

  it("commits a deferred delete only when the undo window ends", async () => {
    const commit = vi.fn(() => Promise.resolve());
    const { promise } = deferDelete(commit);
    vi.advanceTimersByTime(UNDO_WINDOW_MS - 1);
    expect(commit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(commit).toHaveBeenCalledTimes(1);
    await expect(promise).resolves.toBeUndefined();
  });

  it("drops the commit on cancel and rejects with the undone marker", async () => {
    const commit = vi.fn(() => Promise.resolve());
    const deferred = deferDelete(commit);
    expect(deferred.cancel()).toBe(true);
    vi.advanceTimersByTime(UNDO_WINDOW_MS * 2);
    expect(commit).not.toHaveBeenCalled();
    const err = await deferred.promise.catch((e: unknown) => e);
    expect(isDeleteUndone(err)).toBe(true);
    expect(deferred.cancel()).toBe(false);
  });

  it("cannot cancel once committed, and passes commit failures on", async () => {
    const deferred = deferDelete(() => Promise.reject(new Error("disk full")));
    vi.advanceTimersByTime(UNDO_WINDOW_MS);
    expect(deferred.cancel()).toBe(false);
    await expect(deferred.promise).rejects.toThrow("disk full");
  });

  it("flushes pending deletes at once (window close / app quit)", async () => {
    const first = vi.fn(() => Promise.resolve());
    const second = vi.fn(() => Promise.resolve());
    deferDelete(first);
    const cancelled = deferDelete(second);
    cancelled.cancel();
    cancelled.promise.catch(() => undefined);
    await flushPendingDeletes();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    // Nothing runs twice when the timer later fires.
    vi.advanceTimersByTime(UNDO_WINDOW_MS);
    expect(first).toHaveBeenCalledTimes(1);
  });
  it("drops pending deletes without running or rejecting them (test teardown)", async () => {
    const commit = vi.fn(() => Promise.resolve());
    const deferred = deferDelete(commit);
    const settled = vi.fn();
    deferred.promise.then(settled, settled);
    dropPendingDeletes();
    vi.advanceTimersByTime(UNDO_WINDOW_MS);
    await flushPendingDeletes();
    await Promise.resolve();
    expect(commit).not.toHaveBeenCalled();
    expect(settled).not.toHaveBeenCalled();
    expect(deferred.cancel()).toBe(false);
  });

  it("waits for the flushed commits before resolving (#6837)", async () => {
    let finish!: () => void;
    const commit = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    deferDelete(commit);
    let flushed = false;
    const flush = flushPendingDeletes().then(() => (flushed = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(commit).toHaveBeenCalledTimes(1);
    // The write (and, for a connection, its credential removal) is still running.
    expect(flushed).toBe(false);
    finish();
    await flush;
    expect(flushed).toBe(true);
  });

  it("stops waiting for a hung commit after the flush timeout", async () => {
    deferDelete(() => new Promise<void>(() => undefined));
    let flushed = false;
    const flush = flushPendingDeletes().then(() => (flushed = true));
    await vi.advanceTimersByTimeAsync(FLUSH_TIMEOUT_MS - 1);
    expect(flushed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await flush;
    expect(flushed).toBe(true);
  });
});

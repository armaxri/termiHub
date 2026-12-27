/**
 * A transfer leg without a Transfers row shows in the shared progress toast
 * (#9518): Hide while it runs, no Stop (a byte-based round-trip has no
 * cancel), and its outcome under the same id.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ToastProgress } from "@/components/ui/Toast/toast";

const ui = vi.hoisted(() => ({
  toast: {
    progress: vi.fn((spec: ToastProgress) => spec.id),
    loading: vi.fn(),
    success: vi.fn(),
    failure: vi.fn(),
    dismiss: vi.fn(),
  },
}));
vi.mock("@/components/ui", () => ui);
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

import { runBlockingTransfer, runMaybeTrackedTransfer } from "./transferFeedback";
import { TransferBatch, copyBatchWords } from "./transferBatch";

beforeEach(() => vi.clearAllMocks());

describe("transfer legs without a Transfers row (#9518)", () => {
  it("a blocking transfer shows Hide only, then succeeds under the same id", async () => {
    await runBlockingTransfer(() => Promise.resolve(), {
      loading: "Downloading a.txt…",
      success: "Downloaded a.txt",
      errorLabel: "Download",
    });
    expect(ui.toast.loading).not.toHaveBeenCalled();
    const [spec] = ui.toast.progress.mock.calls[0];
    expect(spec.title).toBe("Downloading a.txt…");
    expect(spec.onStop).toBeUndefined();
    expect(ui.toast.success).toHaveBeenCalledWith("Downloaded a.txt", { id: spec.id });
  });

  it("a byte-based leg gets its own progress toast each time", async () => {
    const leg = () => Promise.resolve(false);
    await runMaybeTrackedTransfer("Copy a", leg, { loading: "Copying a…", success: "Copied a" });
    await runMaybeTrackedTransfer("Copy b", leg, { loading: "Copying b…", success: "Copied b" });
    const ids = ui.toast.progress.mock.calls.map(([spec]) => spec.id);
    expect(new Set(ids).size).toBe(2);
    expect(ui.toast.success).toHaveBeenLastCalledWith("Copied b", { id: ids[1] });
  });

  it("a queued leg shows no toast: its Transfers row is the progress", async () => {
    await runMaybeTrackedTransfer("Copy a", () => Promise.resolve(true), {
      loading: "Copying a…",
      success: "Copied a",
      queued: true,
    });
    expect(ui.toast.progress).not.toHaveBeenCalled();
  });

  it("each item of a batch shows in the progress toast", async () => {
    const batch = new TransferBatch(copyBatchWords("/srv"));
    await batch.run("a", () => Promise.resolve(false));
    expect(ui.toast.loading).not.toHaveBeenCalled();
    const [spec] = ui.toast.progress.mock.calls[0];
    expect(spec.title).toBe("Copying a…");
    expect(spec.onStop).toBeUndefined();
    expect(ui.toast.success).toHaveBeenCalledWith("Copied a", { id: spec.id });
  });
});

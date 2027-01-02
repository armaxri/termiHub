/**
 * The shared batch interruption (#9134, #10182): a cause that fails the
 * destination itself (a read-only folder, a full disk, a missing folder) makes
 * Stop the primary button and says the rest will likely fail; a per-item
 * cause keeps Continue primary. A summary that counts failed or untried items
 * offers Try again, which copies exactly those items in a new batch.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ToastFailure } from "@/components/ui";

const ui = vi.hoisted(() => ({
  toast: {
    progress: vi.fn(() => "leg-id"),
    loading: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    failure: vi.fn(),
    dismiss: vi.fn(),
  },
}));
vi.mock("@/components/ui", () => ui);
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

import { TransferBatch, copyBatchWords, runTransferBatch } from "./transferBatch";
import { restWillFailToo } from "./transferFeedback";

const DEST = "/home/visual/logs";
const NAMES = ["access.log", "error.log", "metrics.csv"];

/** Run `NAMES` in a batch whose first item fails with `error`, then finish it. */
async function interruptWith(
  error: unknown,
  onTryAgain?: (names: string[]) => void
): Promise<{ toast: ToastFailure; onContinue: ReturnType<typeof vi.fn> }> {
  const batch = new TransferBatch(copyBatchWords(DEST), onTryAgain);
  for (const name of NAMES) {
    await batch.run(name, () =>
      name === NAMES[0] ? Promise.reject(error) : Promise.resolve(false)
    );
  }
  const onContinue = vi.fn();
  batch.finish(onContinue);
  return { toast: ui.toast.failure.mock.calls[0][0] as ToastFailure, onContinue };
}

beforeEach(() => vi.clearAllMocks());

describe("which button leads an interrupted copy (#10182)", () => {
  it("leads with Stop when the destination folder is read-only", async () => {
    const { toast, onContinue } = await interruptWith(
      new Error(`Permission denied: ${DEST} is read-only`)
    );
    expect(toast.action?.label).toBe("Stop");
    expect(toast.action?.testId).toBe("transfer-batch-stop");
    expect(toast.cancel?.label).toBe("Continue");
    expect(toast.cancel?.testId).toBe("transfer-batch-continue");
    expect(toast.next).toContain("The rest will likely fail for the same reason.");
    toast.cancel!.onClick();
    expect(onContinue).toHaveBeenCalledWith(["error.log", "metrics.csv"]);
  });

  it("leads with Stop when the disk is full", async () => {
    const { toast } = await interruptWith(new Error("No space left on device (os error 28)"));
    expect(toast.action?.label).toBe("Stop");
  });

  it("leads with Stop when a typed cause names the destination folder missing", async () => {
    const { toast } = await interruptWith({
      code: "not_found",
      message: `No such file or directory: ${DEST}/access.log`,
    });
    expect(toast.action?.label).toBe("Stop");
  });

  it("keeps Continue primary for one unreadable source file", async () => {
    const { toast } = await interruptWith(new Error("Permission denied: /srv/app/access.log"));
    expect(toast.action?.label).toBe("Continue");
    expect(toast.cancel?.label).toBe("Stop");
    expect(toast.next).not.toContain("likely fail");
  });

  it("keeps Continue primary for a cause Retry may fix", async () => {
    const { toast } = await interruptWith(new Error(`Connection reset writing ${DEST}/access.log`));
    expect(toast.action?.label).toBe("Continue");
  });
});

describe("restWillFailToo (#10182)", () => {
  it("reads the destination only as a whole path", () => {
    expect(restWillFailToo(new Error(`Permission denied: ${DEST}2/a`), DEST)).toBe(false);
    expect(restWillFailToo(new Error(`Permission denied: ${DEST}/a`), DEST)).toBe(true);
    expect(restWillFailToo(new Error(`Permission denied: ${DEST}`), DEST)).toBe(true);
  });

  it("never reads the root folder into every path", () => {
    expect(restWillFailToo(new Error("Permission denied: /srv/a"), "/")).toBe(false);
  });
});

describe("Try again on the summary (#10182)", () => {
  it("the summary after Stop offers Try again with the failed and untried items", async () => {
    const onTryAgain = vi.fn();
    const { toast } = await interruptWith(
      new Error("Permission denied: /srv/app/access.log"),
      onTryAgain
    );
    toast.cancel!.onClick();
    const [title, options] = ui.toast.warning.mock.calls[0];
    expect(title).toBe(`Copied 0 of 3 items to ${DEST}`);
    expect(options.action.label).toBe("Try again");
    expect(options.action.testId).toBe("transfer-batch-try-again");
    options.action.onClick();
    expect(onTryAgain).toHaveBeenCalledWith(NAMES);
  });

  it("the summary after Continue offers Try again with the failed items", async () => {
    const onTryAgain = vi.fn();
    const batch = new TransferBatch(copyBatchWords(DEST), onTryAgain);
    await batch.run("a", () => Promise.reject(new Error("boom")));
    await batch.run("b", () => Promise.resolve(false));
    batch.finish(vi.fn());
    (ui.toast.failure.mock.calls[0][0] as ToastFailure).action!.onClick();
    await batch.run("b", () => Promise.resolve(false));
    batch.finish(vi.fn());
    const [, options] = ui.toast.warning.mock.calls[0];
    options.action.onClick();
    expect(onTryAgain).toHaveBeenCalledWith(["a"]);
  });

  it("the last item's failure that carries the summary offers Try again", async () => {
    const onTryAgain = vi.fn();
    const batch = new TransferBatch(copyBatchWords(DEST), onTryAgain);
    await batch.run("a", () => Promise.resolve(false));
    await batch.run("b", () => Promise.reject(new Error("boom")));
    batch.finish(vi.fn());
    const toast = ui.toast.failure.mock.calls[0][0] as ToastFailure;
    expect(toast.action?.label).toBe("Try again");
    toast.action!.onClick();
    expect(onTryAgain).toHaveBeenCalledWith(["b"]);
  });

  it("offers no Try again when the caller gives no way to run it", async () => {
    const { toast } = await interruptWith(new Error("Permission denied: /srv/app/access.log"));
    toast.cancel!.onClick();
    const [, options] = ui.toast.warning.mock.calls[0];
    expect(options.action).toBeUndefined();
  });

  it("runTransferBatch's Try again copies exactly the failed and untried items again", async () => {
    const ran: string[] = [];
    let fail = true;
    const items = NAMES.map((name) => ({
      name,
      run: async () => {
        ran.push(name);
        if (name === "error.log" && fail) throw new Error("Permission denied: /srv/app/error.log");
        return false;
      },
    }));
    await runTransferBatch(items, copyBatchWords(DEST));
    (ui.toast.failure.mock.calls[0][0] as ToastFailure).cancel!.onClick();
    fail = false;
    ran.splice(0);
    ui.toast.warning.mock.calls[0][1].action.onClick();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(ran).toEqual(["error.log", "metrics.csv"]);
  });
});

/**
 * The Transfers panel's bulk controls for a running queue (#9599): Cancel all
 * asks before it discards real work (a large amount copied, or an in-place
 * upload that may be left partly written), and Pause all / Resume all act on
 * the whole queue without losing a byte.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/api", () => ({
  transferPause: vi.fn(() => Promise.resolve(true)),
  transferResume: vi.fn(() => Promise.resolve(true)),
  transferCancel: vi.fn(() => Promise.resolve(true)),
  transferRetry: vi.fn(() => Promise.resolve(true)),
}));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return { ...actual, toast: { ...actual.toast, failure: vi.fn() } };
});

import { TransferQueue } from "./TransferQueue";
import { LARGE_PARTIAL_BYTES } from "./transferLeftover";
import { TooltipProvider, toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { transferCancel, transferPause, transferResume } from "@/services/api";
import { ensureTransfersSubscribed } from "@/store/transfersBridge";
import type { TransferEntry } from "@/types/transfer";
import {
  fakeTransferEntry,
  installTransferHarness,
  transfersView,
  type FakeTransferTransport,
} from "@/test/transferHarness";
import { flushAsync } from "@/test/flushAsync";

const GB = 1024 ** 3;

function entry(id: string, overrides: Partial<TransferEntry> = {}): TransferEntry {
  return fakeTransferEntry(id, { sessionId: "sess-a", name: `${id}.bin`, ...overrides });
}

let container: HTMLDivElement;
let root: Root;
let transport: FakeTransferTransport;
let teardown: () => void;

async function render(entries: TransferEntry[]) {
  transport.seed(transfersView(entries));
  await act(async () =>
    root.render(
      <TooltipProvider>
        <TransferQueue />
      </TooltipProvider>
    )
  );
  await flushAsync();
}

/** Anywhere in the page: the confirm renders in a portal. */
function byTestId(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

async function click(testId: string) {
  const el = byTestId(testId);
  expect(el, testId).not.toBeNull();
  await act(async () => el!.click());
  await flushAsync();
}

const cancelled = () =>
  vi
    .mocked(transferCancel)
    .mock.calls.map(([id]) => id)
    .sort();

describe("TransferQueue bulk controls (#9599)", () => {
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

  describe("Cancel all", () => {
    it("cancels at once when little was copied", async () => {
      await render([entry("a", { transferred: 500 }), entry("q", { state: "queued" })]);

      await click("transfer-cancel-all");

      expect(byTestId("transfer-cancel-all-dialog-confirm")).toBeNull();
      expect(cancelled()).toEqual(["a", "q"]);
    });

    it("asks first when the running and paused rows copied a lot together", async () => {
      await render([
        entry("a", { state: "active", transferred: 2 * GB, totalBytes: 4 * GB }),
        entry("p", { state: "paused", transferred: 1.2 * GB, totalBytes: 4 * GB }),
        entry("q", { state: "queued", transferred: 0 }),
        entry("done", { state: "completed" }),
      ]);

      await click("transfer-cancel-all");

      expect(transferCancel).not.toHaveBeenCalled();
      const text = document.body.textContent ?? "";
      expect(text).toContain("Cancel 3 transfers?");
      expect(text).toContain("3.2 GB already copied will be discarded");
      expect(byTestId("transfer-cancel-all-dialog-confirm")?.textContent).toBe("Cancel transfers");
      expect(byTestId("transfer-cancel-all-dialog-cancel")?.textContent).toBe("Keep transferring");
    });

    it("keeps transferring when the user backs out", async () => {
      await render([entry("a", { transferred: 2 * GB, totalBytes: 4 * GB })]);

      await click("transfer-cancel-all");
      await click("transfer-cancel-all-dialog-cancel");

      expect(transferCancel).not.toHaveBeenCalled();
      expect(byTestId("transfer-cancel-all-dialog-confirm")).toBeNull();
    });

    it("cancels every unfinished row once confirmed", async () => {
      await render([
        entry("a", { transferred: 2 * GB, totalBytes: 4 * GB }),
        entry("q", { state: "queued" }),
        entry("bad", { state: "failed" }),
      ]);

      await click("transfer-cancel-all");
      await click("transfer-cancel-all-dialog-confirm");

      expect(cancelled()).toEqual(["a", "q"]);
    });

    it("counts only copied bytes, so a row just under the threshold goes at once", async () => {
      await render([
        entry("a", { transferred: LARGE_PARTIAL_BYTES - 1, totalBytes: 10 * GB }),
        entry("q", { state: "queued", transferred: 0, totalBytes: 10 * GB }),
      ]);

      await click("transfer-cancel-all");

      expect(byTestId("transfer-cancel-all-dialog-confirm")).toBeNull();
      expect(cancelled()).toEqual(["a", "q"]);
    });

    it("names a started in-place upload, however little it wrote", async () => {
      await render([entry("site", { direction: "upload", inPlace: true, name: "index.html" })]);

      await click("transfer-cancel-all");

      const text = document.body.textContent ?? "";
      expect(text).toContain("Cancel 1 transfer?");
      expect(text).toContain("“index.html” may be left partly written on the server");
      expect(byTestId("transfer-cancel-all-dialog-confirm")?.textContent).toBe("Cancel transfer");
    });

    it("is the danger button, set apart from Clear finished", async () => {
      await render([entry("a"), entry("done", { state: "completed" })]);

      const cancelAll = byTestId("transfer-cancel-all");
      expect(cancelAll?.className).toContain("ui-btn--danger");
      expect(byTestId("transfer-queue-bulk")?.contains(cancelAll)).toBe(true);
      expect(byTestId("transfer-queue-bulk")?.contains(byTestId("transfer-clear-finished"))).toBe(
        false
      );
    });
  });

  describe("Pause all / Resume all", () => {
    it("Pause all pauses the running and queued rows only", async () => {
      await render([
        entry("a", { state: "active" }),
        entry("q", { state: "queued" }),
        entry("p", { state: "paused" }),
        entry("done", { state: "completed" }),
        entry("bad", { state: "failed" }),
      ]);

      await click("transfer-pause-all");

      const paused = vi
        .mocked(transferPause)
        .mock.calls.map(([id]) => id)
        .sort();
      expect(paused).toEqual(["a", "q"]);
      expect(transferResume).not.toHaveBeenCalled();
      expect(transferCancel).not.toHaveBeenCalled();
    });

    it("Resume all resumes the paused rows only", async () => {
      await render([
        entry("a", { state: "active" }),
        entry("p1", { state: "paused" }),
        entry("p2", { state: "paused" }),
        entry("done", { state: "completed" }),
      ]);

      await click("transfer-resume-all");

      const resumed = vi
        .mocked(transferResume)
        .mock.calls.map(([id]) => id)
        .sort();
      expect(resumed).toEqual(["p1", "p2"]);
      expect(transferPause).not.toHaveBeenCalled();
    });

    it("shows each only when it has something to act on", async () => {
      await render([entry("p", { state: "paused" })]);
      expect(byTestId("transfer-pause-all")).toBeNull();
      expect(byTestId("transfer-resume-all")).not.toBeNull();

      await render([entry("a", { state: "active" })]);
      expect(byTestId("transfer-pause-all")).not.toBeNull();
      expect(byTestId("transfer-resume-all")).toBeNull();
    });

    it("are keyboard-reachable buttons with accessible names", async () => {
      await render([entry("a", { state: "active" }), entry("p", { state: "paused" })]);

      for (const [id, name] of [
        ["transfer-pause-all", "Pause all"],
        ["transfer-resume-all", "Resume all"],
      ] as const) {
        const button = byTestId(id);
        expect(button?.tagName).toBe("BUTTON");
        expect(button?.textContent).toBe(name);
        expect(button?.tabIndex).toBe(0);
      }
    });

    it("reports the refused ones in one toast", async () => {
      vi.mocked(transferPause).mockImplementation((id) =>
        id === "b" ? Promise.reject(new Error("session gone")) : Promise.resolve(true)
      );
      await render([entry("a", { state: "active" }), entry("b", { state: "active" })]);

      await click("transfer-pause-all");

      expect(toast.failure).toHaveBeenCalledTimes(1);
      expect(vi.mocked(toast.failure).mock.calls[0][0].title).toBe("Couldn't pause 1 transfer");
    });
  });
});

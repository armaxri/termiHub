/**
 * #6495: a transfer row's name is a word-cut `CutName` (#6439/#6413). Its tail
 * is re-measured when the tail, the label or the label's container resizes,
 * and re-measuring rewrites the head's width, which resizes the label and its
 * container. Doing that inside the ResizeObserver callback made the app report
 * "ResizeObserver loop completed with undelivered notifications" during every
 * real SFTP transfer (nightly 47453257331). The re-measure runs on the next
 * animation frame instead, once per tail however many of its boxes resized.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TransferEntryRow } from "@/components/TransferQueue/TransferEntry";
import { TooltipProvider } from "@/components/ui";
import { installResizeObserverMock, type ResizeObserverMock } from "@/test/resizeObserver";
import type { TransferEntry } from "@/types/transfer";

const closed = vi.hoisted(() => [] as HTMLElement[]);
vi.mock("@/utils/ellipsisGap", () => ({
  closeEllipsisGaps: (tails: HTMLElement[]) => closed.push(...tails),
  // The hook registers each tail's sibling-room listener; nothing here measures it.
  onTailRoom: () => {},
}));

const LONG_NAME = "termihub-system-test-upload-payload-0123456789.bin";

function entry(): TransferEntry {
  return {
    id: "t1",
    sessionId: "sess-a",
    direction: "upload",
    name: LONG_NAME,
    path: `/home/test/${LONG_NAME}`,
    state: "active",
    transferred: 40,
    totalBytes: 100,
    percent: 40,
    speedBytesPerSec: 1024,
    etaSeconds: null,
    updatedAt: 0,
  };
}

let container: HTMLDivElement;
let root: Root;
let ro: ResizeObserverMock;
let frames: FrameRequestCallback[];
let originalRaf: typeof requestAnimationFrame;
let originalCancel: typeof cancelAnimationFrame;

function runFrames(): void {
  const due = frames;
  frames = [];
  act(() => {
    for (const cb of due) cb(0);
  });
}

beforeEach(() => {
  closed.length = 0;
  frames = [];
  originalRaf = globalThis.requestAnimationFrame;
  originalCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => frames.push(cb);
  globalThis.cancelAnimationFrame = () => {};
  ro = installResizeObserverMock();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  ro.restore();
  globalThis.requestAnimationFrame = originalRaf;
  globalThis.cancelAnimationFrame = originalCancel;
});

describe("useCloseEllipsisGap resize loop (#6495)", () => {
  it("never re-cuts a transfer row's name inside the ResizeObserver callback", async () => {
    await act(async () =>
      root.render(
        <TooltipProvider>
          <TransferEntryRow
            entry={entry()}
            onPause={vi.fn()}
            onResume={vi.fn()}
            onCancel={vi.fn()}
            onRetry={vi.fn()}
            onRemove={vi.fn()}
          />
        </TooltipProvider>
      )
    );
    const tail = container.querySelector<HTMLElement>(
      '[data-testid="transfer-row-name"] .ui-truncate__tail'
    );
    expect(tail).not.toBeNull();
    expect(tail?.dataset.cut).toBe("word");
    // The mount measures once, before paint (a layout effect's batch, #6584).
    expect(closed).toContain(tail);
    closed.length = 0;

    // The tail, the label and the label's container all report a new size.
    ro.resize(120);
    expect(closed).toEqual([]);

    // The next frame re-cuts the name, once (the folder's tail, #10306, is
    // re-measured in the same frame).
    runFrames();
    expect(closed.filter((t) => t.dataset.cut === "word")).toEqual([tail]);
  });

  it("skips a tail that unmounted before its frame", () => {
    act(() =>
      root.render(
        <TooltipProvider>
          <TransferEntryRow
            entry={entry()}
            onPause={vi.fn()}
            onResume={vi.fn()}
            onCancel={vi.fn()}
            onRetry={vi.fn()}
            onRemove={vi.fn()}
          />
        </TooltipProvider>
      )
    );
    closed.length = 0;
    ro.resize(120);
    act(() => root.render(<div />));
    runFrames();
    expect(closed).toEqual([]);
  });
});

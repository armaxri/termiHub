/**
 * #6584: cut names are measured in batches. Labels mounted together are
 * measured together, once, before paint; the ResizeObserver's first report
 * (the size they were just measured at) does not measure them a second time;
 * and a label out of view waits until it scrolls in, or until the resizing
 * stops.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { MiddleEllipsis } from "@/components/ServiceListItem/MiddleEllipsis";
import type { CloseEllipsisGapsOptions } from "@/utils/ellipsisGap";

const batches = vi.hoisted(() => [] as HTMLElement[][]);
vi.mock("@/utils/ellipsisGap", () => ({
  closeEllipsisGaps: (tails: HTMLElement[], options: CloseEllipsisGapsOptions = {}) => {
    batches.push(tails);
    for (const tail of tails) options.measured?.(tail);
  },
  onSiblingTailRoom: () => {},
}));

import { DEFER_MS } from "./useCloseEllipsisGap";

type Report = (entries: Partial<ResizeObserverEntry>[]) => void;
let resizeReport: Report = () => {};
let viewReport: (entries: Partial<IntersectionObserverEntry>[]) => void = () => {};
let frames: FrameRequestCallback[] = [];

beforeAll(() => {
  // The hook keeps one observer of each kind for the page: install them once.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        resizeReport = (entries) =>
          callback(entries as ResizeObserverEntry[], this as unknown as ResizeObserver);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        viewReport = (entries) =>
          callback(entries as IntersectionObserverEntry[], this as unknown as IntersectionObserver);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  batches.length = 0;
  frames = [];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

function runFrames(): void {
  const due = frames;
  frames = [];
  act(() => {
    for (const cb of due) cb(0);
  });
}

const NAMES = [
  "Edge gateway in the Frankfurt datacenter rack",
  "Edge gateway in the Hamburg datacenter rack",
  "Edge gateway in the Munich datacenter rack",
];

async function mountNames(): Promise<HTMLElement[]> {
  await act(async () =>
    root.render(
      <>
        {NAMES.map((name) => (
          <MiddleEllipsis key={name} text={name} />
        ))}
      </>
    )
  );
  return Array.from(container.querySelectorAll<HTMLElement>(".middle-ellipsis__tail"));
}

/** A resize report for `target`'s box (a word cut follows its tail) at `width` (jsdom lays everything out at 0). */
function resized(target: Element, width: number): Partial<ResizeObserverEntry> {
  return { target, borderBoxSize: [{ inlineSize: width, blockSize: 0 }] };
}

describe("useCloseEllipsisGap batches (#6584)", () => {
  it("measures labels mounted together in one batch, before paint", async () => {
    const tails = await mountNames();
    expect(tails).toHaveLength(3);
    expect(batches).toEqual([tails]);
  });

  it("does not measure again for a report of the size just measured", async () => {
    const tails = await mountNames();
    batches.length = 0;
    // The observer's first report: the heads as they were measured.
    act(() => resizeReport(tails.map((tail) => resized(tail, 0))));
    runFrames();
    expect(batches).toEqual([]);

    // A real resize: measured on the next frame, in one batch.
    act(() => resizeReport(tails.map((tail) => resized(tail, 120))));
    expect(batches).toEqual([]);
    runFrames();
    expect(batches).toEqual([tails]);
  });

  it("leaves a label out of view until it scrolls in", async () => {
    const tails = await mountNames();
    const [hidden, ...shown] = tails;
    act(() => viewReport([{ target: hidden.parentElement!, isIntersecting: false }]));
    batches.length = 0;

    act(() => resizeReport(tails.map((tail) => resized(tail, 120))));
    runFrames();
    expect(batches).toEqual([shown]);

    act(() => viewReport([{ target: hidden.parentElement!, isIntersecting: true }]));
    runFrames();
    expect(batches).toEqual([shown, [hidden]]);
  });

  it("catches a label out of view up once the resizing stops", async () => {
    const tails = await mountNames();
    const [hidden] = tails;
    act(() => viewReport([{ target: hidden.parentElement!, isIntersecting: false }]));
    batches.length = 0;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    act(() => resizeReport([resized(hidden, 140)]));
    runFrames();
    expect(batches).toEqual([]);
    act(() => vi.advanceTimersByTime(DEFER_MS));
    expect(batches).toEqual([[hidden]]);
  });
});

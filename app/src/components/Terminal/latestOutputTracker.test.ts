/**
 * The "Latest output" tracker (#6752): counts lines written below a
 * scrolled-up viewport, shows only while scrolled up with new output, hides at
 * the bottom, and never moves the viewport unless asked to.
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  formatNewLineCount,
  trackLatestOutput,
  type FrameScheduler,
  type LatestOutputState,
  type LatestOutputTerminal,
} from "./latestOutputTracker";

/** A stand-in xterm whose buffer position the test drives. */
class FakeTerminal implements LatestOutputTerminal {
  viewportY = 0;
  baseY = 0;
  scrollToBottomCalls = 0;
  private lineFeedListeners = new Set<() => void>();
  protected scrollListeners = new Set<() => void>();

  get buffer() {
    return { active: { viewportY: this.viewportY, baseY: this.baseY } };
  }

  onLineFeed(listener: () => void) {
    this.lineFeedListeners.add(listener);
    return { dispose: () => this.lineFeedListeners.delete(listener) };
  }

  onScroll(listener: () => void) {
    this.scrollListeners.add(listener);
    return { dispose: () => this.scrollListeners.delete(listener) };
  }

  scrollToBottom() {
    this.scrollToBottomCalls += 1;
    this.viewportY = this.baseY;
    this.scrollListeners.forEach((l) => l());
  }

  /** Write `n` lines; the viewport follows only while at the bottom. */
  writeLines(n: number) {
    for (let i = 0; i < n; i++) {
      const atBottom = this.viewportY >= this.baseY;
      this.baseY += 1;
      if (atBottom) this.viewportY = this.baseY;
      this.lineFeedListeners.forEach((l) => l());
    }
  }

  /** The user scrolls to `y`. */
  scrollTo(y: number) {
    this.viewportY = Math.max(0, Math.min(y, this.baseY));
    this.scrollListeners.forEach((l) => l());
  }

  get listenerCount() {
    return this.lineFeedListeners.size + this.scrollListeners.size;
  }
}

/**
 * A stand-in for xterm 6's viewport (#8507): `scrollToBottom()` moves a DOM
 * scroll area by a relative pixel amount from its last `scrollTop`, and the
 * row then follows `scrollTop / rowHeight`. A text size change alters the row
 * height but leaves `scrollTop` at the old row height's pixels, so the first
 * relative jump after it stops short.
 */
class PixelScrollTerminal extends FakeTerminal {
  rowHeight = 17;
  scrollTop = 0;

  /** The user scrolls to `y`; the scroll area follows at the current row height. */
  override scrollTo(y: number) {
    super.scrollTo(y);
    this.scrollTop = this.viewportY * this.rowHeight;
  }

  /** A text size change: new row height, `scrollTop` untouched. */
  changeRowHeight(rowHeight: number) {
    this.rowHeight = rowHeight;
  }

  override scrollToBottom() {
    this.scrollToBottomCalls += 1;
    const max = this.baseY * this.rowHeight;
    const target = this.scrollTop + (this.baseY - this.viewportY) * this.rowHeight;
    this.scrollTop = Math.max(0, Math.min(max, target));
    this.viewportY = Math.round(this.scrollTop / this.rowHeight);
    this.scrollListeners.forEach((l) => l());
  }
}

/** Frames run only when the test flushes them. */
class ManualFrames implements FrameScheduler {
  private next = 1;
  private queue = new Map<number, () => void>();
  request(callback: () => void) {
    const id = this.next++;
    this.queue.set(id, callback);
    return id;
  }
  cancel(handle: number) {
    this.queue.delete(handle);
  }
  get pending() {
    return this.queue.size;
  }
  flush() {
    const callbacks = [...this.queue.values()];
    this.queue.clear();
    callbacks.forEach((c) => c());
  }
}

describe("trackLatestOutput", () => {
  let term: FakeTerminal;
  let frames: ManualFrames;
  let states: LatestOutputState[];

  beforeEach(() => {
    term = new FakeTerminal();
    term.writeLines(100);
    frames = new ManualFrames();
    states = [];
  });

  const track = () => trackLatestOutput(term, (s) => states.push(s), frames);
  const last = () => states[states.length - 1];

  it("stays hidden while output arrives at the bottom", () => {
    track();
    term.writeLines(50);
    frames.flush();
    expect(states).toEqual([]);
  });

  it("stays hidden when the user scrolls up but no output arrives", () => {
    track();
    term.scrollTo(40);
    frames.flush();
    expect(states).toEqual([]);
  });

  it("appears once output arrives below a scrolled-up viewport, with the count", () => {
    track();
    term.scrollTo(40);
    term.writeLines(3);
    frames.flush();
    expect(last()).toEqual({ visible: true, newLines: 3 });
    term.writeLines(237);
    frames.flush();
    expect(last()).toEqual({ visible: true, newLines: 240 });
  });

  it("batches a burst of output into one update per frame", () => {
    track();
    term.scrollTo(40);
    term.writeLines(500);
    expect(frames.pending).toBe(1);
    frames.flush();
    expect(states).toEqual([{ visible: true, newLines: 500 }]);
  });

  it("never moves the viewport on its own (no yank)", () => {
    track();
    term.scrollTo(40);
    term.writeLines(10);
    frames.flush();
    expect(term.viewportY).toBe(40);
    expect(term.scrollToBottomCalls).toBe(0);
  });

  it("hides when the user scrolls back to the bottom, and restarts the count", () => {
    track();
    term.scrollTo(40);
    term.writeLines(5);
    frames.flush();
    term.scrollTo(term.baseY);
    frames.flush();
    expect(last()).toEqual({ visible: false, newLines: 0 });

    term.scrollTo(10);
    term.writeLines(2);
    frames.flush();
    expect(last()).toEqual({ visible: true, newLines: 2 });
  });

  it("jumpToLatest scrolls to the bottom and hides at once", () => {
    const tracker = track();
    term.scrollTo(40);
    term.writeLines(5);
    frames.flush();
    tracker.jumpToLatest();
    expect(term.scrollToBottomCalls).toBe(1);
    expect(term.viewportY).toBe(term.baseY);
    expect(last()).toEqual({ visible: false, newLines: 0 });
    frames.flush();
    expect(last()).toEqual({ visible: false, newLines: 0 });
  });

  it("jumpToLatest lands at the bottom right after a text size change (#8507)", () => {
    const pixel = new PixelScrollTerminal();
    pixel.writeLines(200);
    const tracker = trackLatestOutput(pixel, (s) => states.push(s), frames);
    pixel.scrollTo(120);
    pixel.writeLines(30);
    frames.flush();
    expect(last()).toEqual({ visible: true, newLines: 30 });
    pixel.changeRowHeight(21);
    tracker.jumpToLatest();
    expect(pixel.viewportY).toBe(pixel.baseY);
    expect(last()).toEqual({ visible: false, newLines: 0 });
  });

  it("jumpToLatest lands at the bottom after the text size shrinks (#8507)", () => {
    const pixel = new PixelScrollTerminal();
    pixel.writeLines(200);
    const tracker = trackLatestOutput(pixel, (s) => states.push(s), frames);
    pixel.scrollTo(20);
    pixel.writeLines(30);
    pixel.changeRowHeight(12);
    tracker.jumpToLatest();
    expect(pixel.viewportY).toBe(pixel.baseY);
  });

  it("ignores a viewport that reads as scrolled up only after the frame ran", () => {
    track();
    term.scrollTo(40);
    term.writeLines(5);
    // Back at the bottom before the frame: the live buffer wins.
    term.viewportY = term.baseY;
    frames.flush();
    expect(states).toEqual([]);
  });

  it("stops listening and drops a pending frame on dispose", () => {
    const tracker = track();
    term.scrollTo(40);
    term.writeLines(5);
    tracker.dispose();
    expect(term.listenerCount).toBe(0);
    expect(frames.pending).toBe(0);
    tracker.jumpToLatest();
    expect(term.scrollToBottomCalls).toBe(0);
  });
});

describe("formatNewLineCount", () => {
  it("shows the exact count up to 999, then 999+", () => {
    expect(formatNewLineCount(1)).toBe("1");
    expect(formatNewLineCount(999)).toBe("999");
    expect(formatNewLineCount(1000)).toBe("999+");
  });
});

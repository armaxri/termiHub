/**
 * Tracks output that arrives below a scrolled-up terminal viewport (#6752).
 *
 * While the user reads earlier output, termiHub stops following new output
 * (#2682, #4851). This tracker counts the lines written below the viewport in
 * that time, so the "Latest output" pill can say that output arrived and how
 * much. It only reads the terminal and never moves the viewport on its own;
 * {@link LatestOutputTracker.jumpToLatest} is the one call that scrolls.
 */

/** The slice of an xterm instance the tracker needs. */
export interface LatestOutputTerminal {
  readonly buffer: { readonly active: { readonly viewportY: number; readonly baseY: number } };
  onScroll(listener: () => void): { dispose(): void };
  onLineFeed(listener: () => void): { dispose(): void };
  scrollToBottom(): void;
}

/** What the pill shows. */
export interface LatestOutputState {
  /** Shown: the viewport is scrolled up and output arrived below it. */
  visible: boolean;
  /** Lines written below the viewport since the user left the bottom. */
  newLines: number;
}

/** The hidden state, shared so equal states compare by identity. */
export const LATEST_OUTPUT_HIDDEN: LatestOutputState = { visible: false, newLines: 0 };

/** Frame scheduling, injectable for tests. */
export interface FrameScheduler {
  request(callback: () => void): number;
  cancel(handle: number): void;
}

const animationFrames: FrameScheduler = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (handle) => cancelAnimationFrame(handle),
};

export interface LatestOutputTracker {
  /** Scroll to the bottom and hide the pill. */
  jumpToLatest(): void;
  dispose(): void;
}

/** Whether the viewport shows something other than the bottom of the buffer. */
function isScrolledUp(terminal: LatestOutputTerminal): boolean {
  const buf = terminal.buffer.active;
  return buf.viewportY < buf.baseY;
}

/**
 * Track `terminal` and report each change of {@link LatestOutputState} to
 * `onChange`. Line feeds only bump a counter; the state is worked out at most
 * once per animation frame from the live buffer, so a burst of output costs one
 * update, and a transient mid-write scroll position (#2682) is not acted on.
 */
export function trackLatestOutput(
  terminal: LatestOutputTerminal,
  onChange: (state: LatestOutputState) => void,
  frames: FrameScheduler = animationFrames
): LatestOutputTracker {
  let newLines = 0;
  let published = LATEST_OUTPUT_HIDDEN;
  let frame: number | null = null;
  let disposed = false;

  const publish = () => {
    frame = null;
    if (disposed) return;
    // Back at the bottom (scrolled, typed, or jumped): the period is over.
    if (!isScrolledUp(terminal)) newLines = 0;
    const next = newLines > 0 ? { visible: true, newLines } : LATEST_OUTPUT_HIDDEN;
    if (next.visible === published.visible && next.newLines === published.newLines) return;
    published = next;
    onChange(next);
  };

  const schedule = () => {
    if (frame === null && !disposed) frame = frames.request(publish);
  };

  const lineFeed = terminal.onLineFeed(() => {
    // At the bottom the viewport follows the line, so nothing is below it.
    if (isScrolledUp(terminal)) {
      newLines += 1;
      schedule();
    } else if (newLines > 0) {
      schedule();
    }
  });
  const scroll = terminal.onScroll(schedule);

  return {
    jumpToLatest() {
      if (disposed) return;
      // One jump is exact: scrollAreaAlign.ts keeps xterm's scroll area in step
      // with the row height after a text size change (#8515).
      terminal.scrollToBottom();
      newLines = 0;
      if (frame !== null) frames.cancel(frame);
      publish();
    },
    dispose() {
      disposed = true;
      lineFeed.dispose();
      scroll.dispose();
      if (frame !== null) frames.cancel(frame);
      frame = null;
    },
  };
}

/** The count as the pill shows it: exact up to 999, then "999+". */
export function formatNewLineCount(newLines: number): string {
  return newLines > 999 ? "999+" : String(newLines);
}

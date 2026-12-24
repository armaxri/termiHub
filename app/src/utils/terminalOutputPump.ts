/**
 * Hand a terminal's staged output to xterm one slice at a time (#6353).
 *
 * xterm parses its write queue in timer turns: about 12 ms of parsing, then a
 * `setTimeout` before the next chunk. Its budget is only checked between chunks,
 * so a chunk is always parsed whole (see `slicedWrite`, #6074).
 *
 * A webview throttles timers when it sees no reason to hurry. WebKit does that to
 * a visible window without focus too: under stress on macOS a flood's turns came
 * about once a second. Handing a whole backlog to xterm as 16 KB slices up front
 * then meant one or two slices per second, so 1.5–2 MB took 25–40 s to drain while
 * the backend stayed paused behind it.
 *
 * So this pump never queues more than one write in xterm. The next slice is
 * handed from the previous one's write callback, which xterm calls inside its
 * parse loop: a slice handed there is parsed in the same turn while the budget
 * lasts, so an unthrottled terminal parses exactly as fast as before. A slice
 * whose parse began a throttled turn late (its write callback came more than
 * {@link THROTTLED_SLICE_LATENCY_MS} after it was handed) shows the timers are
 * throttled: then the whole staged backlog goes next, as one chunk, parsed in that
 * same turn. That blocks the window for the parse of at most the flow's high
 * watermark, which nobody waits on in a window that has no focus. The slice after
 * a whole-backlog write is a small one again, to probe whether the throttling
 * still holds.
 *
 * The memory bound is the flow's: staged plus in-flight bytes are counted the
 * same however they are split.
 */

import { WRITE_SLICE_BYTES, type SlicedWriteTarget } from "@/utils/slicedWrite";
import type { TerminalOutputFlow } from "@/utils/terminalFlowControl";

/**
 * Time from handing a small slice to its write callback above which the page's
 * timers count as throttled. An unthrottled turn comes within a frame or two.
 */
export const THROTTLED_SLICE_LATENCY_MS = 250;

/** The part of {@link TerminalOutputFlow} the pump drives. */
export type PumpedFlow = Pick<
  TerminalOutputFlow,
  "takeBatch" | "written" | "restore" | "inflightBytes" | "hasStaged"
>;

export interface TerminalOutputPumpOptions {
  flow: PumpedFlow;
  target: SlicedWriteTarget;
  /** Monotonic milliseconds. */
  now: () => number;
  /** Whether the document is hidden: a hidden page's output goes as one chunk. */
  hidden: () => boolean;
  /**
   * More output is staged after a write was parsed: hand the next slice, usually
   * through the caller's own gates by calling {@link TerminalOutputPump.pump}.
   */
  next: () => void;
}

/** Feeds one terminal's xterm from its output flow; see the module doc. */
export class TerminalOutputPump {
  private readonly options: TerminalOutputPumpOptions;
  private throttled = false;

  constructor(options: TerminalOutputPumpOptions) {
    this.options = options;
  }

  /** Whether the last small slice showed throttled timers. */
  get timersThrottled(): boolean {
    return this.throttled;
  }

  /** The most bytes the next write may carry. */
  get sliceBytes(): number {
    return this.throttled || this.options.hidden() ? Infinity : WRITE_SLICE_BYTES;
  }

  /**
   * Hand xterm the next slice of staged output, unless a write of the pump's is
   * still being parsed (its callback hands the next one). `onParsed` is called once
   * xterm has parsed this slice, before the next one is handed.
   *
   * Returns `"wrote"`, `"busy"` (nothing to do now) or the error xterm refused the
   * write with; the slice is then staged again, in front.
   */
  pump(onParsed?: () => void): "wrote" | "busy" | { error: unknown } {
    const { flow, target, now, next } = this.options;
    if (flow.inflightBytes > 0) return "busy";
    const batch = flow.takeBatch(false, this.sliceBytes);
    if (batch === null) return "busy";
    const handedAt = now();
    const probe = batch.length <= WRITE_SLICE_BYTES;
    try {
      target.write(batch, () => {
        // A whole-backlog write's parse time says nothing about the timers.
        this.throttled = probe && now() - handedAt > THROTTLED_SLICE_LATENCY_MS;
        flow.written(batch.length);
        onParsed?.();
        if (flow.hasStaged) next();
      });
    } catch (error) {
      flow.restore(batch);
      return { error };
    }
    return "wrote";
  }
}

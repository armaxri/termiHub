/**
 * Terminal output flow control (#4307).
 *
 * xterm.js parses writes asynchronously. A program that floods output (`yes`,
 * `cat` of a huge file) can deliver bytes faster than xterm parses them, and
 * without flow control they pile up in the terminal's output buffer and in
 * xterm's own write queue (xterm throws and discards past 50 MB).
 *
 * This implements xterm's documented write-callback watermark pattern:
 *
 * - Every byte handed to `xterm.write` is counted until its write callback
 *   fires ("in flight"); bytes received but not yet handed over are "staged".
 * - When staged + in-flight exceeds the high watermark the backend is asked to
 *   pause. It then stops reading the session's output, so the PTY
 *   backpressures the program. Once xterm drains below the low watermark the
 *   backend is asked to resume.
 * - Staged output is only handed to xterm while its backlog is under the high
 *   watermark, so xterm's queue stays bounded too.
 * - Agent-hosted sessions pause the same way: the backend forwards the pause to
 *   the agent (`connection.output_flow`, #4416), which stops reading the
 *   session's output on the remote host.
 * - As a last-resort safety net the staged buffer is hard-capped. The cap is
 *   only reached when the producer ignores pause (a session on an agent older
 *   than protocol 0.27.0, which cannot be paused); the oldest staged output is
 *   then dropped, which is still better than xterm throwing it away wholesale.
 *
 * Input (Ctrl+C included) is a separate path and is never held back.
 */

import { setTerminalOutputPaused } from "@/services/api";
import type { SessionId } from "@/types/terminal";
import { callWaiter } from "@/utils/callWaiter";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { terminalDrainWatch } from "@/utils/terminalDrainWatch";

/** Unparsed bytes above which the backend is paused. */
export const FLOW_HIGH_WATERMARK = 2 * 1024 * 1024;
/** Unparsed bytes below which a paused backend is resumed. */
export const FLOW_LOW_WATERMARK = 512 * 1024;
/** Hard cap on staged (not yet handed to xterm) bytes. */
export const FLOW_MAX_STAGED_BYTES = 32 * 1024 * 1024;

export interface TerminalOutputFlowOptions {
  highWatermark?: number;
  lowWatermark?: number;
  maxStagedBytes?: number;
  /** Called on every pause (`true`) / resume (`false`) transition. */
  onPausedChange: (paused: boolean) => void;
  /** Called with the byte count dropped when the staged hard cap is hit. */
  onOverflow?: (droppedBytes: number) => void;
  /** Called after every staged chunk (the drain watch's wake-up, #6353). */
  onPush?: () => void;
  /** Called once from {@link TerminalOutputFlow.dispose}. */
  onDispose?: () => void;
}

/** Staged output plus xterm write-backlog accounting for one terminal. */
export class TerminalOutputFlow {
  private readonly high: number;
  private readonly low: number;
  private readonly maxStaged: number;
  private readonly onPausedChange: (paused: boolean) => void;
  private readonly onOverflow?: (droppedBytes: number) => void;
  private readonly onPush?: () => void;
  private readonly onDispose?: () => void;

  private staged: Uint8Array[] = [];
  private stagedLen = 0;
  private inflight = 0;
  private isPaused = false;
  /** Bytes whose xterm write callback has fired, ever. */
  private drained = 0;
  /** Bytes ever pushed: where the next chunk starts. */
  private received = 0;
  /** Bytes of a repaint xterm has not taken in yet. */
  private repaint = 0;
  /** Who waits for the output up to a position, oldest first. */
  private waiting: { at: number; then: () => void }[] = [];

  constructor(options: TerminalOutputFlowOptions) {
    this.high = options.highWatermark ?? FLOW_HIGH_WATERMARK;
    this.low = options.lowWatermark ?? FLOW_LOW_WATERMARK;
    this.maxStaged = options.maxStagedBytes ?? FLOW_MAX_STAGED_BYTES;
    this.onPausedChange = options.onPausedChange;
    this.onOverflow = options.onOverflow;
    this.onPush = options.onPush;
    this.onDispose = options.onDispose;
  }

  /** Bytes received but not yet handed to xterm. */
  get stagedBytes(): number {
    return this.stagedLen;
  }

  /** Bytes handed to xterm whose write callback has not fired yet. */
  get inflightBytes(): number {
    return this.inflight;
  }

  /** Bytes xterm has parsed (write callback fired) over the flow's life. */
  get drainedBytes(): number {
    return this.drained;
  }

  /** Whether the backend has been asked to pause. */
  get paused(): boolean {
    return this.isPaused;
  }

  /** Whether there is staged output waiting for a flush. */
  get hasStaged(): boolean {
    return this.staged.length > 0;
  }

  /** Stage a received output chunk. */
  push(chunk: Uint8Array): void {
    if (chunk.length === 0) return;
    this.staged.push(chunk);
    this.stagedLen += chunk.length;
    this.received += chunk.length;
    this.enforceCap();
    if (!this.isPaused && this.stagedLen + this.inflight > this.high) {
      this.setPaused(true);
    }
    this.onPush?.();
  }

  /**
   * A repaint of `bytes` is written to xterm past the stage: it is no backlog, but
   * who waits ({@link whenShown}) waits for it. Call the result once xterm has it.
   */
  repainting(bytes: number): () => void {
    this.received += bytes;
    this.repaint += bytes;
    return () => {
      this.repaint -= bytes;
      this.notifyShown();
    };
  }

  /**
   * Call `then` when xterm has taken in all output received so far, and nothing
   * received after it (#6070): at once when nothing is on its way, and never when
   * some of it was dropped, as then nobody can tell what it did.
   */
  whenShown(then: () => void): void {
    if (this.stagedLen + this.inflight + this.repaint === 0) callWaiter(then);
    else this.waiting.push({ at: this.received, then });
  }

  /**
   * Take the staged output as one batch for `xterm.write`, counting it as in
   * flight; only up to where somebody waits ({@link whenShown}). Returns `null` when
   * nothing is staged or xterm's backlog is at the high watermark (the next write
   * callback makes room); `force` ignores the backlog and who waits (final drain on
   * teardown). At most `maxBytes` are taken (a staged chunk is split for that); the
   * rest stays staged, in order.
   */
  takeBatch(force = false, maxBytes = Infinity): Uint8Array | null {
    if (this.staged.length === 0 || (!force && this.inflight >= this.high)) return null;
    const start = this.received - this.stagedLen;
    const until = force ? undefined : this.waiting.find((w) => w.at > start);
    const end = Math.min(until?.at ?? this.received, force ? Infinity : start + maxBytes);
    let count = 0;
    let size = 0;
    while (count < this.staged.length && start + size < end) {
      size += this.staged[count].length;
      count += 1;
    }
    const over = start + size - end;
    if (over > 0) {
      // The last chunk reaches past the limit: its tail stays staged.
      const last = this.staged[count - 1];
      const keep = last.length - over;
      this.staged[count - 1] = last.subarray(0, keep);
      this.staged.splice(count, 0, last.subarray(keep));
      size -= over;
    }
    const chunks = this.staged.splice(0, count);
    let batch = chunks[0];
    if (chunks.length > 1) {
      batch = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        batch.set(chunk, offset);
        offset += chunk.length;
      }
    }
    this.stagedLen -= batch.length;
    this.inflight += batch.length;
    return batch;
  }

  /** xterm's write callback fired for `bytes` previously taken. */
  written(bytes: number): void {
    this.drained += Math.min(bytes, this.inflight);
    this.inflight = Math.max(0, this.inflight - bytes);
    this.resumeIfDrained();
    this.notifyShown();
  }

  /** xterm refused a taken batch: put it back in front of the staged output. */
  restore(batch: Uint8Array): void {
    this.inflight = Math.max(0, this.inflight - batch.length);
    this.staged.unshift(batch);
    this.stagedLen += batch.length;
  }

  /** Drop the staged output: a repaint of the terminal shows it, and who waits for
   * it waits for that ({@link repainting}). */
  discardStaged(): void {
    this.staged = [];
    this.stagedLen = 0;
    this.resumeIfDrained();
  }

  /** The terminal is going away: never leave the backend paused. */
  dispose(): void {
    if (this.isPaused) this.setPaused(false);
    this.onDispose?.();
  }

  private notifyShown(): void {
    const shown = this.received - this.stagedLen - this.inflight - this.repaint;
    while (this.waiting.length > 0 && this.waiting[0].at <= shown) {
      callWaiter(this.waiting.shift()!.then);
    }
  }

  private enforceCap(): void {
    let dropped = 0;
    while (this.stagedLen > this.maxStaged && this.staged.length > 1) {
      const oldest = this.staged.shift() as Uint8Array;
      this.stagedLen -= oldest.length;
      dropped += oldest.length;
    }
    if (dropped === 0) return;
    this.waiting = [];
    this.onOverflow?.(dropped);
  }

  private resumeIfDrained(): void {
    if (this.isPaused && this.stagedLen + this.inflight <= this.low) {
      this.setPaused(false);
    }
  }

  private setPaused(paused: boolean): void {
    this.isPaused = paused;
    this.onPausedChange(paused);
  }
}

/** "pause" or "resume", for log lines. */
function flowVerb(paused: boolean): string {
  return paused ? "pause" : "resume";
}

/** A pause/resume signal sender; see {@link createFlowSignal}. */
export interface FlowSignal {
  (paused: boolean): void;
  /** Resolves once every signal sent so far has been delivered (tests). */
  settled(): Promise<void>;
}

/**
 * Wrap the pause/resume IPC so signals reach the backend one at a time and in
 * order. Two concurrent IPC calls could otherwise land out of order and leave
 * the backend paused after the frontend resumed. A failing send (usually: the
 * session is already gone) is reported through `onError` — a DEBUG Log Viewer
 * line by default — and does not block later signals.
 */
export function createFlowSignal(
  send: (paused: boolean) => Promise<void>,
  onError: (paused: boolean, err: unknown) => void = (paused, err) =>
    frontendLog("terminal_flow", `${flowVerb(paused)} signal failed: ${errorMessage(err)}`)
): FlowSignal {
  let chain: Promise<void> = Promise.resolve();
  const signal = ((paused: boolean) => {
    chain = chain.then(() => send(paused)).catch((err: unknown) => onError(paused, err));
  }) as FlowSignal;
  signal.settled = () => chain;
  return signal;
}

/**
 * A {@link TerminalOutputFlow} bound to a backend session: pause/resume go to
 * the backend over IPC, an overflow is reported through `log`. The backend is
 * told "not paused" up front, so a session reattached after a webview reload
 * never stays paused by a terminal that no longer exists.
 */
export function createSessionOutputFlow(
  sessionId: SessionId,
  log: (message: string) => void
): TerminalOutputFlow {
  const signal = createFlowSignal(
    (paused) => setTerminalOutputPaused(sessionId, paused),
    (paused, err) =>
      log(
        `output flow: ${flowVerb(paused)} signal failed session=${sessionId}: ${errorMessage(err)}`
      )
  );
  signal(false);
  // A drain that stalls explains itself in the app log (#6353).
  const watch = terminalDrainWatch();
  let unwatch = () => {};
  const flow = new TerminalOutputFlow({
    onPausedChange: signal,
    onOverflow: (dropped) =>
      log(`output flow: dropped ${dropped} bytes past the staged cap session=${sessionId}`),
    onPush: () => watch.kick(),
    onDispose: () => unwatch(),
  });
  unwatch = watch.register(sessionId, flow);
  return flow;
}

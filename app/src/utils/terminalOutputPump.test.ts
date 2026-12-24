import { describe, expect, it } from "vitest";
import { WRITE_SLICE_BYTES, writeSliced } from "./slicedWrite";
import { FLOW_HIGH_WATERMARK, TerminalOutputFlow } from "./terminalFlowControl";
import { THROTTLED_SLICE_LATENCY_MS, TerminalOutputPump } from "./terminalOutputPump";

/**
 * A scripted clock plus a model of xterm's `WriteBuffer` (xterm 6): a write to an
 * empty queue schedules a timer turn; a turn parses chunks until 12 ms have passed
 * (checked between chunks only), calls each chunk's callback inside the loop, and
 * schedules the next turn when chunks are left. Timers fire `turnGapMs` after they
 * are set: about 4 ms normally, 2 s in a throttled window (#6353).
 */
function scriptedXterm(turnGapMs: number, parseBytesPerMs = 5000) {
  let now = 0;
  let timerAt: number | null = null;
  const queue: { data: Uint8Array; cb?: () => void }[] = [];
  let offset = 0;
  let turns = 0;
  const parsed: Uint8Array[] = [];
  const target = {
    write(data: Uint8Array, cb?: () => void) {
      if (queue.length === 0) timerAt = now + turnGapMs;
      queue.push({ data, cb });
    },
  };
  const turn = () => {
    turns += 1;
    const start = now;
    while (queue.length > offset) {
      const { data, cb } = queue[offset];
      now += data.length / parseBytesPerMs;
      parsed.push(data);
      cb?.();
      offset += 1;
      if (now - start >= 12) break;
    }
    if (queue.length > offset) timerAt = now + turnGapMs;
    else {
      queue.length = 0;
      offset = 0;
    }
  };
  return {
    target,
    now: () => now,
    get turns() {
      return turns;
    },
    parsed,
    /** Run timer turns until xterm's queue is empty; the time it took. */
    runUntilIdle(maxTurns = 10_000): number {
      const began = now;
      while (timerAt !== null && turns < maxTurns) {
        now = Math.max(now, timerAt);
        timerAt = null;
        turn();
      }
      return now - began;
    },
  };
}

function setup(turnGapMs: number, hidden = false) {
  const xterm = scriptedXterm(turnGapMs);
  const pauses: boolean[] = [];
  const flow = new TerminalOutputFlow({ onPausedChange: (p) => pauses.push(p) });
  const pump: TerminalOutputPump = new TerminalOutputPump({
    flow,
    target: xterm.target,
    now: xterm.now,
    hidden: () => hidden,
    next: () => pump.pump(),
  });
  return { xterm, flow, pump, pauses };
}

const bytes = (n: number, seed = 0) => Uint8Array.from({ length: n }, (_, i) => (i + seed) % 251);
const joined = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/**
 * Byte-for-byte equality without a deep `toEqual` walk: a flood is megabytes, and
 * vitest's element-wise diff of two such arrays timed out on loaded CI runners.
 */
const expectSameBytes = (actual: Uint8Array, expected: Uint8Array) => {
  expect(actual.length).toBe(expected.length);
  expect(Buffer.compare(Buffer.from(actual), Buffer.from(expected))).toBe(0);
};

/** A flood's backlog: the high watermark and a bit, in IPC-sized chunks. */
function flood(flow: TerminalOutputFlow): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  for (let i = 0; flow.stagedBytes <= FLOW_HIGH_WATERMARK; i++) {
    const chunk = bytes(64 * 1024 + 3, i);
    chunks.push(chunk);
    flow.push(chunk);
  }
  return chunks;
}

describe("TerminalOutputPump", () => {
  it("keeps one write in xterm and hands the next from its callback", () => {
    const { xterm, flow, pump } = setup(4);
    flow.push(bytes(3 * WRITE_SLICE_BYTES));
    expect(pump.pump()).toBe("wrote");
    expect(flow.inflightBytes).toBe(WRITE_SLICE_BYTES);
    expect(pump.pump()).toBe("busy");
    xterm.runUntilIdle();
    expect(xterm.parsed.map((p) => p.length)).toEqual([
      WRITE_SLICE_BYTES,
      WRITE_SLICE_BYTES,
      WRITE_SLICE_BYTES,
    ]);
    expect(flow.inflightBytes + flow.stagedBytes).toBe(0);
  });

  it("drains a flood fast and in 16 KB slices while timers run freely", () => {
    const { xterm, flow, pump, pauses } = setup(4);
    const chunks = flood(flow);
    expect(pauses).toEqual([true]);
    pump.pump();
    const took = xterm.runUntilIdle();
    expect(Math.max(...xterm.parsed.map((p) => p.length))).toBe(WRITE_SLICE_BYTES);
    expect(pump.timersThrottled).toBe(false);
    expect(took).toBeLessThan(1000);
    expect(pauses).toEqual([true, false]);
    expectSameBytes(joined(xterm.parsed), joined(chunks));
  });

  it("drains a flood within two throttled turns when timers come every 2 s", () => {
    const { xterm, flow, pump, pauses } = setup(2000);
    const chunks = flood(flow);
    pump.pump();
    const took = xterm.runUntilIdle();
    // The first slice waits for a throttled turn; its late callback hands the
    // rest as one chunk, parsed in the same turn.
    expect(xterm.turns).toBeLessThanOrEqual(2);
    expect(took).toBeLessThan(5000);
    expect(pauses).toEqual([true, false]);
    expectSameBytes(joined(xterm.parsed), joined(chunks));
  });

  it("models the stall it fixes: all 16 KB slices handed up front take ~a minute", () => {
    // What the live path did before #6353: the whole batch as slices at once.
    const xterm = scriptedXterm(2000);
    const flow = new TerminalOutputFlow({ onPausedChange: () => {} });
    flood(flow);
    const batch = flow.takeBatch()!;
    writeSliced(xterm.target, batch, (n) => flow.written(n));
    const took = xterm.runUntilIdle();
    expect(took).toBeGreaterThan(30_000);
  });

  it("probes with a small slice again after a whole-backlog write", () => {
    const { xterm, flow, pump } = setup(2000);
    flood(flow);
    pump.pump();
    xterm.runUntilIdle();
    expect(pump.timersThrottled).toBe(false);
    expect(pump.sliceBytes).toBe(WRITE_SLICE_BYTES);
    // Throttling still holds: the probe shows it, and the rest goes whole.
    flood(flow);
    pump.pump();
    xterm.runUntilIdle();
    const last = xterm.parsed.slice(-2).map((p) => p.length);
    expect(last[0]).toBe(WRITE_SLICE_BYTES);
    expect(last[1]).toBeGreaterThan(FLOW_HIGH_WATERMARK - WRITE_SLICE_BYTES);
  });

  it("counts a small slice parsed in the next free turn as unthrottled", () => {
    const { xterm, flow, pump } = setup(THROTTLED_SLICE_LATENCY_MS - 50);
    flow.push(bytes(2 * WRITE_SLICE_BYTES));
    pump.pump();
    xterm.runUntilIdle();
    expect(pump.timersThrottled).toBe(false);
    expect(xterm.parsed.map((p) => p.length)).toEqual([WRITE_SLICE_BYTES, WRITE_SLICE_BYTES]);
  });

  it("hands a hidden page's backlog as one chunk", () => {
    const { xterm, flow, pump } = setup(1000, true);
    flow.push(bytes(5 * WRITE_SLICE_BYTES));
    pump.pump();
    xterm.runUntilIdle();
    expect(xterm.parsed.map((p) => p.length)).toEqual([5 * WRITE_SLICE_BYTES]);
  });

  it("stages a refused write again, in front", () => {
    const flow = new TerminalOutputFlow({ onPausedChange: () => {} });
    const pump = new TerminalOutputPump({
      flow,
      target: {
        write() {
          throw new Error("full");
        },
      },
      now: () => 0,
      hidden: () => false,
      next: () => {},
    });
    flow.push(bytes(WRITE_SLICE_BYTES + 5));
    const result = pump.pump();
    expect(result).toEqual({ error: new Error("full") });
    expect(flow.stagedBytes).toBe(WRITE_SLICE_BYTES + 5);
    expect(flow.inflightBytes).toBe(0);
  });

  it("calls onParsed per slice before the next is handed", () => {
    const { xterm, flow, pump } = setup(4);
    const seen: number[] = [];
    flow.push(bytes(WRITE_SLICE_BYTES + 1));
    pump.pump(() => seen.push(flow.stagedBytes));
    xterm.runUntilIdle();
    expect(seen).toEqual([1]);
  });
});

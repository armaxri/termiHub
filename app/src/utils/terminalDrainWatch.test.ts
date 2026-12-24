import { describe, it, expect } from "vitest";
import type { TimerHandle } from "@/utils/clock";
import {
  DRAIN_HEARTBEAT_MS,
  DRAIN_STALL_REPEAT_MS,
  TerminalDrainWatch,
  browserPageState,
  type DrainSource,
  type PageState,
} from "./terminalDrainWatch";
import { TerminalOutputFlow } from "./terminalFlowControl";

/** A scripted environment: time only moves when the test says so. */
function makeEnv() {
  let now = 0;
  let timer: { at: number; cb: () => void } | null = null;
  let frame: (() => void) | null = null;
  const lines: string[] = [];
  const page: PageState = { visibility: "visible", nativeVisibility: "hidden", hasFocus: false };
  const env = {
    now: () => now,
    setTimeout: (cb: () => void, ms: number) => {
      timer = { at: now + ms, cb };
      return 1 as unknown as TimerHandle;
    },
    requestFrame: (cb: () => void) => {
      frame = cb;
      return true;
    },
    pageState: () => page,
    log: (m: string) => lines.push(m),
  };
  return {
    env,
    lines,
    page,
    /** Advance to `ms` later; the heartbeat fires at that time if it was due (a late timer). */
    advance(ms: number) {
      now += ms;
      if (timer && timer.at <= now) {
        const t = timer;
        timer = null;
        t.cb();
      }
    },
    serviceFrame() {
      const f = frame;
      frame = null;
      f?.();
    },
    get armed() {
      return timer !== null;
    },
  };
}

/** A source the test changes between heartbeats. */
type ScriptedSource = { -readonly [K in keyof DrainSource]: DrainSource[K] };

function source(over: Partial<DrainSource> = {}): ScriptedSource {
  return { stagedBytes: 0, inflightBytes: 0, drainedBytes: 0, paused: false, ...over };
}

function stallLines(lines: string[]) {
  return lines
    .filter((l) => l.startsWith("output drain stall "))
    .map((l) => JSON.parse(l.slice("output drain stall ".length)));
}

describe("TerminalDrainWatch", () => {
  it("stays idle without output and stops once the backlog is gone", () => {
    const t = makeEnv();
    const watch = new TerminalDrainWatch(t.env);
    const s = source();
    watch.register("s1", s);
    expect(watch.running).toBe(false);
    watch.kick();
    expect(watch.running).toBe(true);
    t.advance(DRAIN_HEARTBEAT_MS);
    expect(watch.running).toBe(false);
    expect(t.lines).toEqual([]);
  });

  it("logs nothing for a drain that keeps making progress", () => {
    const t = makeEnv();
    const watch = new TerminalDrainWatch(t.env);
    const s = { ...source({ paused: false, stagedBytes: 1000 }) };
    watch.register("s1", s);
    watch.kick();
    for (let i = 0; i < 10; i++) {
      s.drainedBytes += 100;
      t.advance(DRAIN_HEARTBEAT_MS);
    }
    expect(t.lines).toEqual([]);
  });

  it("logs one line when a pause outlasts the stall bound, with page and backlog facts", () => {
    const t = makeEnv();
    const watch = new TerminalDrainWatch(t.env);
    const s = source({ paused: true, stagedBytes: 1_500_000, inflightBytes: 500_000 });
    watch.register("s1", s);
    watch.kick();
    t.serviceFrame();
    for (let i = 0; i < 8; i++) {
      s.drainedBytes += 10; // a trickle: progress, but still paused
      t.advance(DRAIN_HEARTBEAT_MS);
    }
    const stalls = stallLines(t.lines);
    expect(stalls).toHaveLength(1);
    expect(stalls[0]).toMatchObject({
      reasons: ["paused"],
      visibility: "visible",
      nativeVisibility: "hidden",
      hasFocus: false,
      timerLateMs: 0,
      sessions: [{ session: "s1", stagedBytes: 1_500_000, inflightBytes: 500_000 }],
    });
    expect(stalls[0].sessions[0].pausedMs).toBeGreaterThan(5000);
    expect(stalls[0].lastFrameAgeMs).toBeGreaterThan(5000);
  });

  it("logs a late heartbeat and the age of a frame that never came", () => {
    const t = makeEnv();
    const watch = new TerminalDrainWatch(t.env);
    const s = source({ inflightBytes: 16_000 });
    watch.register("s1", s);
    watch.kick();
    t.advance(DRAIN_HEARTBEAT_MS + 7000); // throttled timer, no frame serviced
    const [stall] = stallLines(t.lines);
    expect(stall.reasons).toContain("timer-late");
    expect(stall.timerLateMs).toBe(7000);
    expect(stall.lastFrameAgeMs).toBeNull();
    expect(stall.framePendingMs).toBe(8000);
  });

  it("logs a backlog that does not shrink, repeats at most every repeat bound, and logs recovery", () => {
    const t = makeEnv();
    const watch = new TerminalDrainWatch(t.env);
    const s = source({ stagedBytes: 4096 });
    watch.register("s1", s);
    watch.kick();
    for (let i = 0; i < 40; i++) t.advance(DRAIN_HEARTBEAT_MS);
    const stalls = stallLines(t.lines);
    expect(stalls.map((x) => x.reasons)).toEqual([["no-progress"], ["no-progress"]]);
    expect(stalls[1].stalledMs).toBe(DRAIN_STALL_REPEAT_MS);

    s.stagedBytes = 0;
    s.drainedBytes = 4096;
    t.advance(DRAIN_HEARTBEAT_MS);
    expect(t.lines[t.lines.length - 1]).toMatch(/^output drain recovered \{"stalledMs":/);
    t.advance(DRAIN_HEARTBEAT_MS);
    expect(watch.running).toBe(false);
  });

  it("records the last real visibility and focus events", () => {
    const t = makeEnv();
    const watch = new TerminalDrainWatch(t.env);
    watch.register("s1", source({ paused: true, stagedBytes: 1 }));
    watch.noteVisibility("hidden");
    watch.noteFocus("blur");
    watch.kick();
    for (let i = 0; i < 6; i++) t.advance(DRAIN_HEARTBEAT_MS);
    const [stall] = stallLines(t.lines);
    expect(stall.lastVisibilityEvent).toEqual({ state: "hidden", ageMs: 6000 });
    expect(stall.lastFocusEvent).toEqual({ kind: "blur", ageMs: 6000 });
  });

  it("stops watching an unregistered source", () => {
    const t = makeEnv();
    const watch = new TerminalDrainWatch(t.env);
    const stop = watch.register("s1", source({ paused: true, stagedBytes: 1 }));
    watch.kick();
    stop();
    t.advance(DRAIN_HEARTBEAT_MS);
    expect(watch.running).toBe(false);
  });

  it("drives off a real output flow: push kicks it, the drained count is progress", () => {
    const t = makeEnv();
    const watch = new TerminalDrainWatch(t.env);
    let unwatch = () => {};
    const flow = new TerminalOutputFlow({
      highWatermark: 100,
      lowWatermark: 20,
      onPausedChange: () => {},
      onPush: () => watch.kick(),
      onDispose: () => unwatch(),
    });
    unwatch = watch.register("s1", flow);
    flow.push(new Uint8Array(150));
    expect(watch.running).toBe(true);
    const batch = flow.takeBatch() as Uint8Array;
    flow.written(batch.length);
    expect(flow.drainedBytes).toBe(150);
    t.advance(DRAIN_HEARTBEAT_MS);
    expect(watch.running).toBe(false);
    flow.dispose();
    flow.push(new Uint8Array(1));
    t.advance(DRAIN_HEARTBEAT_MS);
    expect(watch.running).toBe(false);
    expect(t.lines).toEqual([]);
  });
});

describe("browserPageState", () => {
  it("reads the engine's visibility past a page-level override", () => {
    const native = document.visibilityState;
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "overridden",
    });
    try {
      const state = browserPageState();
      expect(state.visibility).toBe("overridden");
      expect(state.nativeVisibility).toBe(native);
      expect(typeof state.hasFocus).toBe("boolean");
    } finally {
      delete (document as unknown as Record<string, unknown>).visibilityState;
    }
  });
});

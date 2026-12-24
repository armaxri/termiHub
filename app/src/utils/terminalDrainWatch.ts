/**
 * Terminal output drain watch (#6353).
 *
 * A flooded terminal pauses its backend until xterm has parsed the backlog
 * (see `terminalFlowControl`). That drain normally takes well under a second.
 * Under stress on macOS it has been seen to take 25–40 s while the backend and
 * the test bridge stayed responsive, which points at the webview throttling the
 * page's timers (xterm parses in timer-sliced chunks).
 *
 * This watch makes such a stall explain itself in the app log. While any
 * terminal has a backlog it runs a 1 s heartbeat; when the heartbeat fires more
 * than {@link DRAIN_STALL_MS} late, a terminal stays paused that long, or a
 * backlog does not shrink for that long, it writes one structured line to the
 * durable log: page visibility (both what the page is told and what the browser
 * engine says, since the test bridge forces the former to "visible"), focus, the
 * last visibility/focus events, the timer lateness, the age of the last
 * animation frame and every terminal's backlog. While the stall lasts the line
 * repeats at most every {@link DRAIN_STALL_REPEAT_MS}; its end is logged once.
 *
 * It is idle (no timer) while no terminal has a backlog.
 */

import { clock, type TimerHandle } from "@/utils/clock";
import { frontendDurableInfo } from "@/utils/frontendLog";

/** Heartbeat period while a backlog exists. */
export const DRAIN_HEARTBEAT_MS = 1000;
/** Lateness, pause or no-progress span that counts as a stall. */
export const DRAIN_STALL_MS = 5000;
/** Least time between two stall lines of one stall. */
export const DRAIN_STALL_REPEAT_MS = 30_000;

/** What the watch reads from one terminal's output flow. */
export interface DrainSource {
  readonly stagedBytes: number;
  readonly inflightBytes: number;
  readonly drainedBytes: number;
  readonly paused: boolean;
}

/** The page facts a stall line records. */
export interface PageState {
  /** `document.visibilityState` as the page sees it. */
  visibility: string;
  /** The engine's own visibility state, past any page-level override. */
  nativeVisibility: string;
  hasFocus: boolean;
}

/** What the watch needs from its environment; tests script it. */
export interface DrainWatchEnv {
  now(): number;
  setTimeout(callback: () => void, ms: number): TimerHandle;
  /** Ask for one animation frame; `false` where there are none. */
  requestFrame(callback: () => void): boolean;
  pageState(): PageState;
  log(message: string): void;
}

interface Tracked {
  label: string;
  source: DrainSource;
  lastDrained: number;
  /** When the drained count last grew, or the backlog was last empty. */
  progressAt: number;
  /** When the current pause began (`null` while not paused). */
  pausedAt: number | null;
}

/** One terminal's numbers in a stall line. */
interface SessionReport {
  session: string;
  stagedBytes: number;
  inflightBytes: number;
  pausedMs: number | null;
  noProgressMs: number;
}

/** Watches every registered terminal's drain; see the module doc. */
export class TerminalDrainWatch {
  private readonly env: DrainWatchEnv;
  private readonly tracked = new Set<Tracked>();
  private timer: TimerHandle | null = null;
  private expectedAt = 0;
  private lastFrameAt: number | null = null;
  private frameRequestedAt: number | null = null;
  private lastVisibilityEvent: { state: string; at: number } | null = null;
  private lastFocusEvent: { kind: string; at: number } | null = null;
  /** When the current stall began and was last logged (`null`: none). */
  private stall: { since: number; loggedAt: number } | null = null;

  constructor(env: DrainWatchEnv) {
    this.env = env;
  }

  /**
   * Watch `source`, named `label` in the log. Call {@link kick} whenever it
   * gets output. Returns the function that stops watching it.
   */
  register(label: string, source: DrainSource): () => void {
    const now = this.env.now();
    const entry: Tracked = {
      label,
      source,
      lastDrained: source.drainedBytes,
      progressAt: now,
      pausedAt: null,
    };
    this.tracked.add(entry);
    return () => {
      this.tracked.delete(entry);
    };
  }

  /** A terminal got output: make sure the heartbeat runs. Cheap when it does. */
  kick(): void {
    if (this.timer !== null) return;
    this.arm(this.env.now());
  }

  /** A real `visibilitychange` (seen before any page-level override swallows it). */
  noteVisibility(state: string): void {
    this.lastVisibilityEvent = { state, at: this.env.now() };
  }

  /** A window `focus` / `blur` event. */
  noteFocus(kind: "focus" | "blur"): void {
    this.lastFocusEvent = { kind, at: this.env.now() };
  }

  /** Whether the heartbeat is running (tests). */
  get running(): boolean {
    return this.timer !== null;
  }

  private arm(now: number): void {
    this.expectedAt = now + DRAIN_HEARTBEAT_MS;
    this.timer = this.env.setTimeout(() => this.tick(), DRAIN_HEARTBEAT_MS);
    this.requestFrame(now);
  }

  private requestFrame(now: number): void {
    if (this.frameRequestedAt !== null) return;
    const asked = this.env.requestFrame(() => {
      this.frameRequestedAt = null;
      this.lastFrameAt = this.env.now();
    });
    if (asked) this.frameRequestedAt = now;
  }

  private tick(): void {
    this.timer = null;
    const now = this.env.now();
    const lateMs = Math.max(0, now - this.expectedAt);
    let backlog = false;
    const reasons = new Set<string>();
    if (lateMs > DRAIN_STALL_MS) reasons.add("timer-late");
    const sessions: SessionReport[] = [];
    for (const t of this.tracked) {
      const { stagedBytes, inflightBytes, drainedBytes, paused } = t.source;
      const pending = stagedBytes + inflightBytes;
      if (drainedBytes !== t.lastDrained || pending === 0) {
        t.lastDrained = drainedBytes;
        t.progressAt = now;
      }
      if (paused) t.pausedAt ??= now;
      else t.pausedAt = null;
      if (pending === 0 && !paused) continue;
      backlog = true;
      const pausedMs = t.pausedAt === null ? null : now - t.pausedAt;
      const noProgressMs = now - t.progressAt;
      if (pausedMs !== null && pausedMs > DRAIN_STALL_MS) reasons.add("paused");
      if (pending > 0 && noProgressMs > DRAIN_STALL_MS) reasons.add("no-progress");
      sessions.push({ session: t.label, stagedBytes, inflightBytes, pausedMs, noProgressMs });
    }

    if (reasons.size > 0) {
      if (this.stall === null) {
        this.stall = { since: now, loggedAt: now };
        this.logStall(now, lateMs, [...reasons], sessions);
      } else if (now - this.stall.loggedAt >= DRAIN_STALL_REPEAT_MS) {
        this.stall.loggedAt = now;
        this.logStall(now, lateMs, [...reasons], sessions);
      }
    } else if (this.stall !== null) {
      this.env.log(
        `output drain recovered ${JSON.stringify({ stalledMs: now - this.stall.since, timerLateMs: lateMs, backlog })}`
      );
      this.stall = null;
    }

    if (backlog || this.stall !== null) this.arm(now);
  }

  private logStall(now: number, lateMs: number, reasons: string[], sessions: SessionReport[]) {
    const page = this.env.pageState();
    const line = {
      reasons,
      stalledMs: this.stall ? now - this.stall.since : 0,
      timerLateMs: lateMs,
      lastFrameAgeMs: this.lastFrameAt === null ? null : now - this.lastFrameAt,
      framePendingMs: this.frameRequestedAt === null ? null : now - this.frameRequestedAt,
      ...page,
      lastVisibilityEvent: this.lastVisibilityEvent && {
        state: this.lastVisibilityEvent.state,
        ageMs: now - this.lastVisibilityEvent.at,
      },
      lastFocusEvent: this.lastFocusEvent && {
        kind: this.lastFocusEvent.kind,
        ageMs: now - this.lastFocusEvent.at,
      },
      sessions,
    };
    this.env.log(`output drain stall ${JSON.stringify(line)}`);
  }
}

/** The engine's visibility state, read past a page-level override of the property. */
function nativeVisibilityState(): string {
  try {
    const getter = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState")?.get;
    return getter ? String(getter.call(document)) : document.visibilityState;
  } catch {
    return "unknown";
  }
}

/** The page facts for a stall line, read from the live document. */
export function browserPageState(): PageState {
  return {
    visibility: document.visibilityState,
    nativeVisibility: nativeVisibilityState(),
    hasFocus: document.hasFocus(),
  };
}

let shared: TerminalDrainWatch | null = null;

/** The app's one drain watch, wired to the real page on first use. */
export function terminalDrainWatch(): TerminalDrainWatch {
  if (shared) return shared;
  const watch = new TerminalDrainWatch({
    now: () => clock.monotonic(),
    setTimeout: (cb, ms) => clock.setTimeout(cb, ms),
    requestFrame: (cb) => {
      if (typeof requestAnimationFrame !== "function") return false;
      requestAnimationFrame(() => cb());
      return true;
    },
    pageState: browserPageState,
    log: (message) => frontendDurableInfo("terminal_flow", message),
  });
  if (typeof window !== "undefined") {
    // Capture on `window` runs before the test bridge's document-level listener
    // that swallows `visibilitychange` (#2480), so the real changes are seen.
    window.addEventListener(
      "visibilitychange",
      () => watch.noteVisibility(nativeVisibilityState()),
      true
    );
    window.addEventListener("focus", () => watch.noteFocus("focus"));
    window.addEventListener("blur", () => watch.noteFocus("blur"));
  }
  shared = watch;
  return watch;
}

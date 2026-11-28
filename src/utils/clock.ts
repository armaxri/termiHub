/**
 * The frontend's one clock seam (#6150, audit TST-013).
 *
 * App code reads time and schedules timers through {@link clock} instead of
 * calling `Date.now()`, `performance.now()`, `setTimeout` or `setInterval`
 * directly; ESLint rejects the raw forms outside this file (see
 * `eslint.config.js`). Two things follow:
 *
 * - The default clock looks the globals up **at call time**, so
 *   `vi.useFakeTimers()`, `vi.setSystemTime()` and `vi.spyOn(Date, "now")`
 *   keep working unchanged for code that goes through the seam.
 * - A test that wants a fully scripted clock (a pinned timestamp in a parity
 *   test, a manually stepped scheduler) installs one with {@link installClock}
 *   and restores the previous one afterwards. Production never installs one,
 *   so there is no test-only branch in shipped code.
 */

/** A timer handle as returned by {@link Clock.setTimeout} / {@link Clock.setInterval}. */
export type TimerHandle = ReturnType<typeof globalThis.setTimeout>;

/**
 * A timer callback. Called with no arguments; typed loosely so a promise's
 * `resolve` can be passed straight in (`new Promise((r) => clock.setTimeout(r, ms))`).
 */
export type TimerCallback = (...args: never[]) => void;

/** Everything app code needs from "time". */
export interface Clock {
  /** Wall-clock milliseconds since the epoch (the `Date.now()` value). */
  now(): number;
  /** Monotonic milliseconds for measuring durations (the `performance.now()` value). */
  monotonic(): number;
  /** Run `callback` once after `ms` milliseconds. */
  setTimeout(callback: TimerCallback, ms?: number): TimerHandle;
  /** Cancel a pending {@link Clock.setTimeout}; `undefined` is a no-op. */
  clearTimeout(handle: TimerHandle | undefined): void;
  /** Run `callback` every `ms` milliseconds. */
  setInterval(callback: TimerCallback, ms?: number): TimerHandle;
  /** Cancel a {@link Clock.setInterval}; `undefined` is a no-op. */
  clearInterval(handle: TimerHandle | undefined): void;
}

/* eslint-disable no-restricted-properties -- the seam itself */
const systemClock: Clock = {
  now: () => Date.now(),
  monotonic: () => performance.now(),
  setTimeout: (callback, ms) => globalThis.setTimeout(callback as () => void, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle),
  setInterval: (callback, ms) => globalThis.setInterval(callback as () => void, ms),
  clearInterval: (handle) => globalThis.clearInterval(handle),
};
/* eslint-enable no-restricted-properties */

let current: Clock = systemClock;

/**
 * The clock app code uses. Its methods always forward to the installed clock,
 * so a module may keep a reference to `clock` (or destructure nothing from it)
 * and still see a clock installed later by a test.
 */
export const clock: Clock = {
  now: () => current.now(),
  monotonic: () => current.monotonic(),
  setTimeout: (callback, ms) => current.setTimeout(callback, ms),
  clearTimeout: (handle) => current.clearTimeout(handle),
  setInterval: (callback, ms) => current.setInterval(callback, ms),
  clearInterval: (handle) => current.clearInterval(handle),
};

/**
 * Replace parts of the clock (the rest keeps the current behaviour) and return
 * a function that restores the clock that was installed before.
 *
 * Intended for tests: `const restore = installClock({ now: () => 1_000 });`
 * then `restore()` in `afterEach`.
 */
export function installClock(overrides: Partial<Clock>): () => void {
  const previous = current;
  current = { ...previous, ...overrides };
  return () => {
    current = previous;
  };
}

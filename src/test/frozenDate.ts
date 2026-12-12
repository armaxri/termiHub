import { afterAll, beforeEach, vi } from "vitest";

/** A local midday, far from midnight in every time zone's day. */
export const FROZEN_NOW = new Date(2026, 5, 10, 12, 0, 0);

/**
 * Freeze `new Date()` / `Date.now()` for the calling test file (#7415).
 *
 * Tests that build "today 01:56" or "tomorrow 02:00" from the wall clock and
 * then let the component compare it with its own `new Date()` break when the
 * two reads fall on different days, e.g. a run that crosses midnight. Call this
 * at the top of the file, before any fixture is built: it freezes right away,
 * so module-level fixtures see the frozen day too, and again before each test,
 * so a test that swapped in its own fake timers does not leak the real clock.
 * Only `Date` is faked; timers stay real.
 */
export function freezeDate(now: Date = FROZEN_NOW): void {
  const install = () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
  };
  install();
  beforeEach(install);
  afterAll(() => {
    vi.useRealTimers();
  });
}

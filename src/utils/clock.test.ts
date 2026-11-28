import { afterEach, describe, expect, it, vi } from "vitest";
import { clock, installClock } from "./clock";

describe("clock seam (#6150)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("follows vi.setSystemTime for now()", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-02T03:04:05Z"));
    expect(clock.now()).toBe(Date.parse("2026-01-02T03:04:05Z"));
  });

  it("follows a Date.now spy installed after import", () => {
    vi.spyOn(Date, "now").mockReturnValue(42);
    expect(clock.now()).toBe(42);
  });

  it("schedules through fake timers installed after import", () => {
    vi.useFakeTimers();
    const fired = vi.fn();
    clock.setTimeout(fired, 1_000);
    vi.advanceTimersByTime(999);
    expect(fired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fired).toHaveBeenCalledTimes(1);
  });

  it("cancels timeouts and intervals", () => {
    vi.useFakeTimers();
    const once = vi.fn();
    const tick = vi.fn();
    const timeout = clock.setTimeout(once, 10);
    const interval = clock.setInterval(tick, 10);
    vi.advanceTimersByTime(25);
    expect(tick).toHaveBeenCalledTimes(2);
    clock.clearTimeout(timeout);
    clock.clearInterval(interval);
    clock.clearTimeout(undefined);
    vi.advanceTimersByTime(100);
    expect(once).toHaveBeenCalledTimes(1);
    expect(tick).toHaveBeenCalledTimes(2);
  });

  it("reports monotonic time from performance.now", () => {
    vi.spyOn(performance, "now").mockReturnValue(7.5);
    expect(clock.monotonic()).toBe(7.5);
  });

  it("installClock overrides only the given parts and restores the previous clock", () => {
    vi.spyOn(Date, "now").mockReturnValue(5);
    const restoreOuter = installClock({ now: () => 1_000 });
    const restoreInner = installClock({ monotonic: () => 3 });
    expect(clock.now()).toBe(1_000);
    expect(clock.monotonic()).toBe(3);
    restoreInner();
    expect(clock.now()).toBe(1_000);
    restoreOuter();
    expect(clock.now()).toBe(5);
  });
});

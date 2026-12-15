import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  destroyWindowSafely,
  WINDOW_TEARDOWN_SETTLE_MS,
  type DestroyableWindow,
} from "./destroyWindow";

function fakeWindow(overrides: Partial<DestroyableWindow> = {}) {
  const calls: string[] = [];
  const win: DestroyableWindow = {
    label: "win-1",
    hide: vi.fn(async () => {
      calls.push("hide");
    }),
    show: vi.fn(async () => {
      calls.push("show");
    }),
    destroy: vi.fn(async () => {
      calls.push("destroy");
    }),
    ...overrides,
  };
  return { win, calls };
}

describe("destroyWindowSafely (#6368)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("hides the window and destroys it only after the settle delay", async () => {
    const { win, calls } = fakeWindow();
    const done = destroyWindowSafely(win);
    await vi.advanceTimersByTimeAsync(0);
    // A frame still in flight must reach a window that still exists.
    expect(calls).toEqual(["hide"]);
    await vi.advanceTimersByTimeAsync(WINDOW_TEARDOWN_SETTLE_MS - 1);
    expect(win.destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(calls).toEqual(["hide", "destroy"]);
  });

  it("still destroys the window when hiding it fails", async () => {
    const { win, calls } = fakeWindow({
      hide: vi.fn(() => Promise.reject(new Error("not allowed"))),
    });
    const done = destroyWindowSafely(win, 10);
    await vi.advanceTimersByTimeAsync(10);
    await done;
    expect(calls).toEqual(["destroy"]);
  });

  it("shows the window again and rethrows when the destroy fails", async () => {
    const { win, calls } = fakeWindow({
      destroy: vi.fn(() => Promise.reject(new Error("gone wrong"))),
    });
    const done = destroyWindowSafely(win, 10);
    const outcome = expect(done).rejects.toThrow("gone wrong");
    await vi.advanceTimersByTimeAsync(10);
    await outcome;
    expect(calls).toEqual(["hide", "show"]);
  });
});

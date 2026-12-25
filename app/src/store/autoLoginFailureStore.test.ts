import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createDepartedWatcher, shownIds } from "./departedState";
import {
  dismissAutoLoginFailure,
  recordAutoLoginFailure,
  resetAutoLoginFailures,
  trackedAutoLoginFailures,
} from "./autoLoginFailureStore";

const failure = { reason: "rejected" as const, timeoutSecs: 10 };

describe("autoLoginFailureStore (#8752)", () => {
  beforeEach(() => resetAutoLoginFailures());
  afterEach(() => vi.useRealTimers());

  it("records a failure per session; dismissing an unknown one changes nothing", () => {
    recordAutoLoginFailure({ sessionId: "s1", failure });
    expect(trackedAutoLoginFailures()).toBe(1);
    dismissAutoLoginFailure("nope");
    dismissAutoLoginFailure("s1");
    expect(trackedAutoLoginFailures()).toBe(1);
  });

  it("forgets a session once no tab shows it (#7329)", () => {
    vi.useFakeTimers();
    let tabs = [{ id: "t1", sessionId: "s1" }];
    const watcher = createDepartedWatcher(() => shownIds(tabs), 10);
    recordAutoLoginFailure({ sessionId: "s1", failure });
    tabs = [];
    watcher.changed();
    vi.advanceTimersByTime(20);
    expect(trackedAutoLoginFailures()).toBe(0);
    watcher.dispose();
  });
});

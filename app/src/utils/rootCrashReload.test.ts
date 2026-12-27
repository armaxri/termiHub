/**
 * #9371: the root crash count and the "skip the restore" request survive a
 * window reload through `sessionStorage`, are read once per load, and a crash
 * long after a healthy load starts the count again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installClock } from "@/utils/clock";
import {
  carriedRootCrashReload,
  reloadAfterRootCrash,
  resetRootCrashReloadForTests,
  ROOT_CRASH_LOOP_WINDOW_MS,
  ROOT_CRASH_RELOAD_KEY,
  rootCrashesInARow,
  skipRestoreThisLoad,
} from "./rootCrashReload";

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

let now = 0;
let restoreClock: () => void;
const reload = vi.fn();
const realLocation = window.location;

/** Simulate the next page load: module state is fresh, sessionStorage is kept. */
function nextLoad(): void {
  resetRootCrashReloadForTests();
}

beforeEach(() => {
  now = 1_000;
  restoreClock = installClock({ monotonic: () => now });
  window.sessionStorage.clear();
  resetRootCrashReloadForTests();
  reload.mockReset();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...realLocation, reload },
  });
});

afterEach(() => {
  restoreClock();
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
});

describe("rootCrashReload", () => {
  it("counts the first crash of a fresh start as one", () => {
    expect(rootCrashesInARow()).toBe(1);
    expect(skipRestoreThisLoad()).toBe(false);
  });

  it("carries the crash count across a reload", () => {
    reloadAfterRootCrash(rootCrashesInARow(), false);
    expect(reload).toHaveBeenCalledTimes(1);

    nextLoad();
    expect(rootCrashesInARow()).toBe(2);
    reloadAfterRootCrash(rootCrashesInARow(), false);

    nextLoad();
    expect(rootCrashesInARow()).toBe(3);
  });

  it("reads the record once and clears it, so a later reload starts clean", () => {
    reloadAfterRootCrash(1, true);
    nextLoad();
    expect(carriedRootCrashReload()).toEqual({ crashes: 1, skipRestore: true });
    expect(window.sessionStorage.getItem(ROOT_CRASH_RELOAD_KEY)).toBeNull();
    // Still answered for the rest of this load.
    expect(skipRestoreThisLoad()).toBe(true);

    nextLoad();
    expect(carriedRootCrashReload()).toEqual({ crashes: 0, skipRestore: false });
  });

  it("asks the next load to skip the restore only when told to", () => {
    reloadAfterRootCrash(2, true);
    nextLoad();
    expect(skipRestoreThisLoad()).toBe(true);
    reloadAfterRootCrash(3, false);
    nextLoad();
    expect(skipRestoreThisLoad()).toBe(false);
  });

  it("starts the count again when the crash comes long after the load", () => {
    reloadAfterRootCrash(2, false);
    nextLoad();
    carriedRootCrashReload();
    now += ROOT_CRASH_LOOP_WINDOW_MS + 1;
    expect(rootCrashesInARow()).toBe(1);
  });

  it("treats an unreadable record as none", () => {
    window.sessionStorage.setItem(ROOT_CRASH_RELOAD_KEY, "{not json");
    expect(carriedRootCrashReload()).toEqual({ crashes: 0, skipRestore: false });
    nextLoad();
    window.sessionStorage.setItem(ROOT_CRASH_RELOAD_KEY, '{"crashes":-4,"skipRestore":"yes"}');
    expect(carriedRootCrashReload()).toEqual({ crashes: 0, skipRestore: false });
  });
});

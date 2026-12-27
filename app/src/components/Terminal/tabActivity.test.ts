/**
 * A background tab's unseen activity (#8360): output and a bell on a tab that
 * is not shown mark it, the shown tab never, showing the tab clears the mark,
 * the output mark obeys its setting, and the bell is announced politely and
 * rate-limited.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANNOUNCE_COALESCE_MS,
  onAnnouncement,
  resetAnnouncerForTest,
  type ComposedAnnouncement,
} from "@/services/announcer";
import { installClock } from "@/utils/clock";
import {
  BELL_ANNOUNCE_INTERVAL_MS,
  OUTPUT_SETTLE_MS,
  announceShownBell,
  forgetTabActivity,
  markTabActivitySeen,
  outputMarkEnabled,
  reportTabActivity,
  resetTabActivityForTest,
  shownTabActivity,
  useTabActivityStore,
  watchTabActivity,
  type ActivityTerminal,
} from "./tabActivity";

const activityOf = (tabId: string) => useTabActivityStore.getState().activity[tabId];

/** A terminal whose output and bell the test fires by hand. */
function fakeTerminal() {
  const listeners = { output: [] as Array<() => void>, bell: [] as Array<() => void> };
  const disposed = { output: 0, bell: 0 };
  const terminal: ActivityTerminal = {
    onWriteParsed: (l) => {
      listeners.output.push(l);
      return { dispose: () => (disposed.output += 1) };
    },
    onBell: (l) => {
      listeners.bell.push(l);
      return { dispose: () => (disposed.bell += 1) };
    },
  };
  return {
    terminal,
    disposed,
    print: () => listeners.output.forEach((l) => l()),
    ring: () => listeners.bell.forEach((l) => l()),
  };
}

describe("tab activity (#8360)", () => {
  let now = 0;
  let restoreClock: () => void;
  let spoken: ComposedAnnouncement[];

  beforeEach(() => {
    vi.useFakeTimers();
    now = 1_000_000;
    restoreClock = installClock({ now: () => now, monotonic: () => now });
    resetTabActivityForTest();
    resetAnnouncerForTest();
    spoken = [];
    onAnnouncement((a) => spoken.push(a));
  });

  afterEach(() => {
    resetAnnouncerForTest();
    restoreClock();
    vi.useRealTimers();
  });

  const flushAnnouncements = () => vi.advanceTimersByTime(ANNOUNCE_COALESCE_MS);

  it("marks a background tab that rings the bell", () => {
    reportTabActivity("t1", "bell", { onScreen: false, title: "build" });
    expect(activityOf("t1")).toBe("bell");
  });

  it("marks a background tab that prints output", () => {
    reportTabActivity("t1", "output", { onScreen: false });
    expect(activityOf("t1")).toBe("output");
  });

  it("never marks the shown tab", () => {
    reportTabActivity("t1", "output", { onScreen: true });
    reportTabActivity("t1", "bell", { onScreen: true, title: "build" });
    flushAnnouncements();
    expect(activityOf("t1")).toBeUndefined();
    expect(spoken).toEqual([]);
  });

  it("keeps a bell over later output", () => {
    reportTabActivity("t1", "bell", { onScreen: false });
    reportTabActivity("t1", "output", { onScreen: false });
    expect(activityOf("t1")).toBe("bell");
  });

  it("raises output to a bell", () => {
    reportTabActivity("t1", "output", { onScreen: false });
    reportTabActivity("t1", "bell", { onScreen: false });
    expect(activityOf("t1")).toBe("bell");
  });

  it("clears the mark when the tab is shown", () => {
    reportTabActivity("t1", "bell", { onScreen: false });
    reportTabActivity("t2", "output", { onScreen: false });
    markTabActivitySeen("t1");
    expect(activityOf("t1")).toBeUndefined();
    expect(activityOf("t2")).toBe("output");
  });

  it("forgets a closed tab", () => {
    reportTabActivity("t1", "output", { onScreen: false });
    forgetTabActivity("t1");
    expect(activityOf("t1")).toBeUndefined();
  });

  describe("the output mark setting", () => {
    it("defaults to on", () => {
      expect(outputMarkEnabled(undefined)).toBe(true);
      expect(outputMarkEnabled(true)).toBe(true);
      expect(outputMarkEnabled(false)).toBe(false);
    });

    it("hides the output mark when off, and never the bell", () => {
      expect(shownTabActivity("output", true)).toBe("output");
      expect(shownTabActivity("output", false)).toBeUndefined();
      expect(shownTabActivity("bell", false)).toBe("bell");
      expect(shownTabActivity(undefined, true)).toBeUndefined();
    });
  });

  describe("the bell announcement", () => {
    it("is polite and names the tab", () => {
      reportTabActivity("t1", "bell", { onScreen: false, title: "build" });
      flushAnnouncements();
      expect(spoken).toEqual([{ message: "Bell in build.", politeness: "polite" }]);
    });

    it("is spoken at most once per interval per tab", () => {
      reportTabActivity("t1", "bell", { onScreen: false, title: "build" });
      flushAnnouncements();
      now += 1_000;
      reportTabActivity("t1", "bell", { onScreen: false, title: "build" });
      flushAnnouncements();
      now += BELL_ANNOUNCE_INTERVAL_MS - 1_000 - 1;
      reportTabActivity("t1", "bell", { onScreen: false, title: "build" });
      flushAnnouncements();
      expect(spoken).toHaveLength(1);

      now += 1;
      // The announcer's own repeat guard would drop the same sentence; a
      // different tab title keeps this test about the tracker's limit.
      reportTabActivity("t1", "bell", { onScreen: false, title: "build (2)" });
      flushAnnouncements();
      expect(spoken).toHaveLength(2);
    });

    it("folds tabs that ring together into one sentence", () => {
      reportTabActivity("t1", "bell", { onScreen: false, title: "build" });
      reportTabActivity("t2", "bell", { onScreen: false, title: "logs" });
      flushAnnouncements();
      expect(spoken).toEqual([
        { message: "2 background tabs rang the bell: build and logs.", politeness: "polite" },
      ]);
    });

    it('is spoken for the shown terminal as "Bell", politely (#9458)', () => {
      announceShownBell("t1");
      flushAnnouncements();
      expect(spoken).toEqual([{ message: "Bell.", politeness: "polite" }]);
    });

    it("is spoken for the shown terminal at most once per interval per tab (#9458)", () => {
      announceShownBell("t1");
      flushAnnouncements();
      now += BELL_ANNOUNCE_INTERVAL_MS - 1;
      announceShownBell("t1");
      flushAnnouncements();
      expect(spoken).toHaveLength(1);

      now += 1;
      announceShownBell("t1");
      flushAnnouncements();
      expect(spoken).toHaveLength(2);
    });

    it("shares one interval between a tab's background and shown bells (#9458)", () => {
      reportTabActivity("t1", "bell", { onScreen: false, title: "build" });
      flushAnnouncements();
      now += 1_000;
      announceShownBell("t1");
      flushAnnouncements();
      expect(spoken).toHaveLength(1);
    });

    it("is not spoken for output", () => {
      reportTabActivity("t1", "output", { onScreen: false });
      flushAnnouncements();
      expect(spoken).toEqual([]);
    });
  });

  describe("watchTabActivity", () => {
    it("hands every bell to onBell with whether its tab is shown (#8495)", () => {
      let onScreen = true;
      const onBell = vi.fn();
      const t = fakeTerminal();
      watchTabActivity(t.terminal, {
        tabId: "t1",
        isOnScreen: () => onScreen,
        title: () => "build",
        onBell,
      });
      t.ring();
      onScreen = false;
      t.ring();
      expect(onBell.mock.calls).toEqual([[true], [false]]);
      expect(activityOf("t1")).toBe("bell");
    });

    it("reports output and the bell while the tab is not shown", () => {
      let onScreen = false;
      const t = fakeTerminal();
      watchTabActivity(t.terminal, {
        tabId: "t1",
        isOnScreen: () => onScreen,
        title: () => "build",
      });
      now += OUTPUT_SETTLE_MS;
      t.print();
      expect(activityOf("t1")).toBe("output");
      t.ring();
      expect(activityOf("t1")).toBe("bell");

      markTabActivitySeen("t1");
      onScreen = true;
      t.print();
      t.ring();
      expect(activityOf("t1")).toBeUndefined();
    });

    it("ignores output while the session starts, but not a bell", () => {
      const t = fakeTerminal();
      watchTabActivity(t.terminal, { tabId: "t1", isOnScreen: () => false, title: () => "x" });
      now += OUTPUT_SETTLE_MS - 1;
      t.print();
      expect(activityOf("t1")).toBeUndefined();
      t.ring();
      expect(activityOf("t1")).toBe("bell");
    });

    it("stops listening once disposed", () => {
      const t = fakeTerminal();
      const watch = watchTabActivity(t.terminal, {
        tabId: "t1",
        isOnScreen: () => false,
        title: () => "x",
      });
      watch.dispose();
      expect(t.disposed).toEqual({ output: 1, bell: 1 });
    });
  });
});

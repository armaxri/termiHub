import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  ANNOUNCE_COALESCE_MS,
  ANNOUNCE_REPEAT_SUPPRESS_MS,
  announce,
  composeAnnouncements,
  enqueueAnnouncement,
  onAnnouncement,
  resetAnnouncerForTest,
  type AnnouncementItem,
  type ComposedAnnouncement,
} from "./announcer";

/** A groupable background-tab item, as the session feed raises it. */
function tabItem(name: string, verb = "disconnected"): AnnouncementItem {
  return {
    text: `${name} ${verb} (background tab)`,
    politeness: "assertive",
    key: `tab:${name}`,
    group: { noun: "background tab", verb, name },
  };
}

describe("composeAnnouncements (#6595)", () => {
  it("speaks a single item as its own sentence", () => {
    expect(composeAnnouncements([tabItem("prod-db")])).toEqual({
      message: "prod-db disconnected (background tab).",
      politeness: "assertive",
    });
  });

  it("folds ten tabs dropping at once into one sentence", () => {
    const names = Array.from({ length: 10 }, (_, i) => `web-${i + 1}`);
    expect(composeAnnouncements(names.map((n) => tabItem(n)))?.message).toBe(
      "10 background tabs disconnected: web-1, web-2, web-3 and 7 more."
    );
  });

  it("lists up to three names in full", () => {
    expect(composeAnnouncements(["a", "b", "c"].map((n) => tabItem(n)))?.message).toBe(
      "3 background tabs disconnected: a, b and c."
    );
  });

  it("keeps different outcomes apart and is assertive when any item is", () => {
    const composed = composeAnnouncements([
      { text: "Connected to edge", politeness: "polite", key: "agent:edge" },
      tabItem("a"),
      tabItem("b"),
      tabItem("c", "failed"),
    ]);
    expect(composed).toEqual({
      message:
        "Connected to edge. 2 background tabs disconnected: a and b. c failed (background tab).",
      politeness: "assertive",
    });
  });

  it("speaks only the latest state of a key within a burst", () => {
    const composed = composeAnnouncements([
      { text: "Lost connection to edge, reconnecting", politeness: "assertive", key: "agent:e" },
      { text: "edge reconnected", politeness: "polite", key: "agent:e" },
    ]);
    expect(composed).toEqual({ message: "edge reconnected.", politeness: "polite" });
  });

  it("returns null for an empty burst", () => {
    expect(composeAnnouncements([])).toBeNull();
  });
});

describe("announce() coalescing and rate limiting (#6595)", () => {
  let spoken: ComposedAnnouncement[];

  beforeEach(() => {
    vi.useFakeTimers();
    resetAnnouncerForTest();
    spoken = [];
    onAnnouncement((a) => spoken.push(a));
  });

  afterEach(() => {
    resetAnnouncerForTest();
    vi.useRealTimers();
  });

  it("waits for the burst window, then speaks once", () => {
    for (const name of ["a", "b", "c", "d"]) enqueueAnnouncement(tabItem(name));
    vi.advanceTimersByTime(ANNOUNCE_COALESCE_MS - 1);
    expect(spoken).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(spoken).toEqual([
      {
        message: "4 background tabs disconnected: a, b, c and 1 more.",
        politeness: "assertive",
      },
    ]);
  });

  it("suppresses an identical sentence within the repeat window", () => {
    announce("edge disconnected", "assertive");
    vi.advanceTimersByTime(ANNOUNCE_COALESCE_MS);
    announce("edge disconnected", "assertive");
    vi.advanceTimersByTime(ANNOUNCE_COALESCE_MS);
    expect(spoken).toHaveLength(1);

    vi.advanceTimersByTime(ANNOUNCE_REPEAT_SUPPRESS_MS);
    announce("edge disconnected", "assertive");
    vi.advanceTimersByTime(ANNOUNCE_COALESCE_MS);
    expect(spoken).toHaveLength(2);
  });

  it("a flapping link inside one burst ends on its latest state", () => {
    announce("Lost connection to edge, reconnecting", "assertive", { key: "agent:edge" });
    announce("edge reconnected", "polite", { key: "agent:edge" });
    announce("Lost connection to edge, reconnecting", "assertive", { key: "agent:edge" });
    vi.advanceTimersByTime(ANNOUNCE_COALESCE_MS);
    expect(spoken).toEqual([
      { message: "Lost connection to edge, reconnecting.", politeness: "assertive" },
    ]);
  });

  it("ignores empty messages", () => {
    announce("   ");
    vi.advanceTimersByTime(ANNOUNCE_COALESCE_MS);
    expect(spoken).toEqual([]);
  });
});

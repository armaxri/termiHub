import { describe, it, expect } from "vitest";
import type { TabStatus } from "@/utils/tabStatus";
import { overflowEndKind, overflowStatusSummary, worstOverflowStatus } from "./tabOverflowStatus";

// The "N more" button's state mark and name (#7935): the worst state among
// the tabs it hides, and how many hidden tabs are in each state that needs
// attention.

describe("worstOverflowStatus (#7935)", () => {
  it("has no mark while every hidden tab is healthy or has no state", () => {
    expect(worstOverflowStatus([])).toBeUndefined();
    expect(worstOverflowStatus(["connected", undefined, "starting", "finished"])).toBeUndefined();
  });

  it("lets a failed tab win over every other state", () => {
    const all: TabStatus[] = ["connecting", "exited", "disconnected", "evicted", "failed"];
    expect(worstOverflowStatus(all)).toBe("failed");
    expect(worstOverflowStatus([...all].reverse())).toBe("failed");
  });

  it("ranks dropped over exited, exited over taken over, taken over over connecting", () => {
    expect(worstOverflowStatus(["exited", "disconnected", "connecting"])).toBe("disconnected");
    expect(worstOverflowStatus(["connecting", "exited", "evicted"])).toBe("exited");
    expect(worstOverflowStatus(["connecting", "evicted", "connected"])).toBe("evicted");
    expect(worstOverflowStatus(["connected", "connecting"])).toBe("connecting");
  });

  it("counts a tab waiting for its device or agent, after a connecting one (#9390)", () => {
    expect(worstOverflowStatus(["connected", "waiting"])).toBe("waiting");
    expect(worstOverflowStatus(["waiting", "connecting"])).toBe("connecting");
    expect(overflowStatusSummary(2, ["waiting", "connected"])).toBe("2 more tabs, 1 waiting");
  });
});

describe("overflowStatusSummary (#7935)", () => {
  it("says only the count when no hidden tab needs attention", () => {
    expect(overflowStatusSummary(4, ["connected", undefined, "starting"])).toBe("4 more tabs");
  });

  it("names each state that needs attention, worst first", () => {
    expect(overflowStatusSummary(3, ["connected", "disconnected", "connected"])).toBe(
      "3 more tabs, 1 ended"
    );
    expect(
      overflowStatusSummary(5, ["exited", "disconnected", "failed", "disconnected", "connecting"])
    ).toBe("5 more tabs, 1 failed, 2 ended, 1 exited, 1 connecting");
    expect(overflowStatusSummary(2, ["evicted", "connected"])).toBe("2 more tabs, 1 taken over");
  });

  it("uses the singular for one tab", () => {
    expect(overflowStatusSummary(1, ["failed"])).toBe("1 more tab, 1 failed");
  });
});

describe("overflowEndKind (#8279)", () => {
  it("lets a dropped link or a lost device win over a calm end", () => {
    expect(overflowEndKind(["user", "ended", "link"])).toBe("link");
    expect(overflowEndKind(["user", "device"])).toBe("device");
  });

  it("takes the first calm end when none is a warning", () => {
    expect(overflowEndKind(["user", "ended"])).toBe("user");
  });

  it("has none when no hidden tab ended", () => {
    expect(overflowEndKind([undefined])).toBeUndefined();
    expect(overflowEndKind([])).toBeUndefined();
  });
});

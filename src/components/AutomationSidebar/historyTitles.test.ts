import { describe, it, expect } from "vitest";
import {
  automationRunStartTitle,
  automationRunTook,
  distinguishingTailLengths,
} from "./historyFormat";

describe("distinguishingTailLengths (#6247)", () => {
  it("keeps the default end for names that differ at their end", () => {
    const keep = distinguishingTailLengths(["History macro be18cb12", "History macro 4f0a77c3"]);
    expect(keep.get("History macro be18cb12")).toBe(8);
    expect(keep.get("History macro 4f0a77c3")).toBe(8);
  });

  it("cuts at the end names that share their end but differ sooner", () => {
    const keep = distinguishingTailLengths(["History macro 7a71e1b1", "History caller 7a71e1b1"]);
    expect(keep.get("History macro 7a71e1b1")).toBe(0);
    expect(keep.get("History caller 7a71e1b1")).toBe(0);
  });

  it("keeps enough of the end to reach a difference deep inside", () => {
    const a = "Nightly backup database A 7a71e1b1";
    const b = "Nightly backup database B 7a71e1b1";
    const keep = distinguishingTailLengths([a, b]);
    // " 7a71e1b1" is 9, the differing letter one more.
    expect(keep.get(a)).toBe(10);
    expect(a.slice(-10)).toBe("A 7a71e1b1");
  });

  it("keeps the default for a lone name and counts repeated names once", () => {
    const keep = distinguishingTailLengths(["Deploy", "Deploy"]);
    expect(keep.get("Deploy")).toBe(8);
  });
});

describe("automationRunStartTitle (#6247)", () => {
  it("titles a run by how it started", () => {
    expect(automationRunStartTitle({ origin: "manual" })).toBe("Run by you");
    expect(automationRunStartTitle({ origin: "palette" })).toBe("From the command palette");
    expect(automationRunStartTitle({ origin: "scheduled" })).toBe("By a schedule");
    expect(automationRunStartTitle({ origin: "scheduled" }, "Nightly")).toBe(
      "By schedule “Nightly”"
    );
    expect(automationRunStartTitle({ origin: "on-output-match" })).toBe(
      "When the terminal output matched"
    );
    expect(automationRunStartTitle({ origin: "run-by-automation" })).toBe(
      "Started by another automation"
    );
    expect(automationRunStartTitle({ origin: "run-by-automation", startedByName: "Caller" })).toBe(
      "Started by Caller"
    );
  });
});

describe("automationRunTook (#6247)", () => {
  it("says the duration as such", () => {
    const t0 = "2026-11-30T10:20:19.000Z";
    expect(automationRunTook({ startedAt: t0, endedAt: "2026-11-30T10:20:19.400Z" })).toBe(
      "took under 1s"
    );
    expect(automationRunTook({ startedAt: t0, endedAt: "2026-11-30T10:20:24.000Z" })).toBe(
      "took 5s"
    );
    expect(automationRunTook({ startedAt: t0, endedAt: "nope" })).toBe("");
  });
});

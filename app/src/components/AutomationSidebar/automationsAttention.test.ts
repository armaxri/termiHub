import { describe, expect, it } from "vitest";
import { automationsBadgeSince } from "./automationsAttention";

describe("automationsBadgeSince (#9496, #9555)", () => {
  const start = Date.parse("2026-10-01T08:00:00Z");

  it("counts from the session start before the view was looked at", () => {
    expect(automationsBadgeSince(null, start)).toBe(start);
  });

  it("counts from the last time the view was left", () => {
    expect(automationsBadgeSince("2026-10-01T09:00:00Z", start)).toBe(
      Date.parse("2026-10-01T09:00:00Z")
    );
  });

  it("never counts from before the session start", () => {
    expect(automationsBadgeSince("2026-10-01T07:00:00Z", start)).toBe(start);
  });
});

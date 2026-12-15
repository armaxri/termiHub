import { describe, it, expect } from "vitest";
import { formatSetupElapsed, setupElapsedView, SETUP_QUIET_LIMIT_MS } from "./agentSetupElapsed";

describe("agent setup clock (#6692)", () => {
  it.each([
    [0, "0:00"],
    [999, "0:00"],
    [42_000, "0:42"],
    [125_000, "2:05"],
    [3_725_000, "1:02:05"],
    [-5_000, "0:00"],
  ])("formats %d ms as %s", (ms, text) => {
    expect(formatSetupElapsed(ms)).toBe(text);
  });

  it("is not stalled while steps keep coming", () => {
    const view = setupElapsedView(200_000, 100_000, 190_000);
    expect(view).toEqual({ elapsed: "1:40", quietFor: "0:10", stalled: false });
  });

  it("is stalled after the quiet limit without a step", () => {
    const since = 100_000;
    expect(setupElapsedView(since + SETUP_QUIET_LIMIT_MS - 1, since).stalled).toBe(false);
    const view = setupElapsedView(since + SETUP_QUIET_LIMIT_MS, since);
    expect(view).toEqual({ elapsed: "1:00", quietFor: "1:00", stalled: true });
  });
});

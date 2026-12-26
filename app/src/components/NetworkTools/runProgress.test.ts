import { describe, it, expect } from "vitest";
import { estimateSecondsLeft, runProgressText } from "./runProgress";

describe("estimateSecondsLeft (#9210)", () => {
  it("projects the observed rate onto what is left", () => {
    expect(estimateSecondsLeft(50, 100, 10_000)).toBe(10);
  });

  it("gives no estimate before 5% is done, without a total, or when done", () => {
    expect(estimateSecondsLeft(4, 100, 10_000)).toBeNull();
    expect(estimateSecondsLeft(50, null, 10_000)).toBeNull();
    expect(estimateSecondsLeft(100, 100, 10_000)).toBeNull();
  });

  it("never says 0 s while work is left", () => {
    expect(estimateSecondsLeft(99, 100, 10)).toBe(1);
  });
});

describe("runProgressText (#9210)", () => {
  it("joins the count, the extras and the time left", () => {
    expect(
      runProgressText("Swept", { done: 37, total: 254, secondsLeft: 40 }, { extras: ["3 up"] })
    ).toBe("Swept 37 of 254 · 3 up · ~40s left");
  });

  it("says 'of up to' for a limit and leaves out what is unknown", () => {
    expect(
      runProgressText("Tracing… hop", { done: 7, total: 30, secondsLeft: null }, { upTo: true })
    ).toBe("Tracing… hop 7 of up to 30");
    expect(runProgressText("Checked", { done: 7, total: null, secondsLeft: null })).toBe(
      "Checked 7"
    );
  });
});

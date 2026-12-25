import { describe, it, expect } from "vitest";
import { holdBackCandidate, splitStack, type StackEntry, type StackKind } from "./toastStackModel";

/** A stack from kinds, newest first. */
function stackOf(...kinds: StackKind[]): StackEntry[] {
  return kinds.map((kind, i) => ({ sonnerId: `s${i}`, id: `t${i}`, kind }));
}

describe("toast stack ranking (#8553)", () => {
  it("splits the stack at its capacity, newest first", () => {
    const { visible, hidden } = splitStack(stackOf("plain", "failure", "offer", "failure"), 3);
    expect(visible.map((e) => e.id)).toEqual(["t0", "t1", "t2"]);
    expect(hidden.map((e) => e.id)).toEqual(["t3"]);
  });

  it("holds back the oldest plain toast in view while a failure is out of view", () => {
    const entries = stackOf("plain", "plain", "plain", "failure", "failure");
    expect(holdBackCandidate(entries, 3)?.id).toBe("t2");
  });

  it("holds nothing back while every failure is in view", () => {
    expect(holdBackCandidate(stackOf("failure", "plain", "plain", "plain"), 3)).toBeNull();
    expect(holdBackCandidate(stackOf("plain", "plain"), 3)).toBeNull();
  });

  it("never holds back an undo offer or a loading toast", () => {
    expect(holdBackCandidate(stackOf("offer", "loading", "offer", "failure"), 3)).toBeNull();
  });

  it("ranks warnings with failures, ahead of a plain toast", () => {
    expect(holdBackCandidate(stackOf("offer", "plain", "failure", "failure"), 3)?.id).toBe("t1");
  });

  it("works at a capacity of one (docked or pinned)", () => {
    expect(holdBackCandidate(stackOf("plain", "failure"), 1)?.id).toBe("t0");
  });
});

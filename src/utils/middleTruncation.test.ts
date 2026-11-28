import { describe, expect, it } from "vitest";
import { MIDDLE_TRUNCATION_TAIL_CHARS, splitForMiddleTruncation } from "./middleTruncation";

describe("splitForMiddleTruncation (#6214)", () => {
  it("keeps the last characters as the tail", () => {
    expect(splitForMiddleTruncation("History macro be18cb12")).toEqual({
      head: "History macro ",
      tail: "be18cb12",
    });
    expect(MIDDLE_TRUNCATION_TAIL_CHARS).toBe(8);
  });

  it("leaves a label of at most twice the tail whole", () => {
    expect(splitForMiddleTruncation("sixteen-chars-xx")).toEqual({
      head: "sixteen-chars-xx",
      tail: "",
    });
    expect(splitForMiddleTruncation("abcdefgh", 0)).toEqual({ head: "abcdefgh", tail: "" });
  });

  it("splits on code points, never inside an emoji", () => {
    const parts = splitForMiddleTruncation("🚀🚀🚀🚀🚀abc", 3);
    expect(parts).toEqual({ head: "🚀🚀🚀🚀🚀", tail: "abc" });
  });
});

import { describe, expect, it } from "vitest";
import { countsByState, joinWords, joinWordsCapped, quoteName } from "./joinWords";

describe("joinWords", () => {
  it("joins with commas and a final “and”", () => {
    expect(joinWords([])).toBe("");
    expect(joinWords(["a"])).toBe("a");
    expect(joinWords(["a", "b"])).toBe("a and b");
    expect(joinWords(["a", "b", "c"])).toBe("a, b and c");
  });
});

describe("joinWordsCapped (#8440)", () => {
  it("lists up to three words in full", () => {
    expect(joinWordsCapped(["a", "b", "c"])).toBe("a, b and c");
  });

  it("cuts a longer list with “and N more”, never “and 1 more”", () => {
    expect(joinWordsCapped(["a", "b", "c", "d"])).toBe("a, b and 2 more");
    expect(joinWordsCapped(["a", "b", "c", "d", "e"])).toBe("a, b and 3 more");
  });

  it("takes a custom cap", () => {
    expect(joinWordsCapped(["a", "b", "c"], 2)).toBe("a and 2 more");
  });
});

describe("quoteName (#8440)", () => {
  it("quotes with curly quotes", () => {
    expect(quoteName("sshtest")).toBe("“sshtest”");
  });
});

describe("countsByState (#8756)", () => {
  it("names the noun once, on the first count", () => {
    expect(
      countsByState(
        [
          { count: 1, word: "connected" },
          { count: 2, word: "failed" },
        ],
        "agent"
      )
    ).toEqual(["1 agent connected", "2 failed"]);
  });

  it("leaves out zero counts, so the noun goes on the first one shown", () => {
    expect(
      countsByState(
        [
          { count: 0, word: "connected" },
          { count: 3, word: "failed" },
        ],
        "agent"
      )
    ).toEqual(["3 agents failed"]);
  });

  it("puts the noun before a state that is a noun itself, as is", () => {
    expect(countsByState([{ count: 2, word: "errors", nounWord: true }], "service")).toEqual([
      "2 service errors",
    ]);
    expect(countsByState([{ count: 2, word: "offline" }], "service")).toEqual([
      "2 services offline",
    ]);
  });

  it("takes an irregular plural", () => {
    expect(countsByState([{ count: 2, word: "running" }], "file server")).toEqual([
      "2 file servers running",
    ]);
  });
});

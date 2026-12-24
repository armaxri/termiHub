import { describe, expect, it } from "vitest";
import { joinWords, joinWordsCapped, quoteName } from "./joinWords";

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

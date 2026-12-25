import { describe, it, expect } from "vitest";
import {
  findMatchRange,
  matchCountLabel,
  matchPositionLabel,
  noResultsLabel,
  searchPlaceholder,
  NO_SEARCH_HIT,
  searchCountLabel,
  searchHit,
} from "./searchHighlight";

describe("findMatchRange (#6840)", () => {
  it("finds the match ignoring case", () => {
    expect(findMatchRange("Production DB", "db")).toEqual({ start: 11, end: 13 });
  });

  it("maps a diacritic-insensitive match back to the original text", () => {
    expect(findMatchRange("Café Server", "cafe")).toEqual({ start: 0, end: 4 });
    // Decomposed input: "e" + combining acute is two code units, one letter.
    expect(findMatchRange("Cafe\u0301 X", "cafe x")).toEqual({ start: 0, end: 7 });
  });

  it("returns null when there is no match or no query", () => {
    expect(findMatchRange("web", "db")).toBeNull();
    expect(findMatchRange("web", "  ")).toBeNull();
    expect(findMatchRange("", "web")).toBeNull();
  });
});

describe("matchCountLabel (#6840)", () => {
  it("names the count", () => {
    expect(matchCountLabel(0)).toBe("No matches");
    expect(matchCountLabel(1)).toBe("1 match");
    expect(matchCountLabel(12)).toBe("12 matches");
  });
});

describe("searchCountLabel (#8570)", () => {
  it("counts only while something is searched", () => {
    expect(searchCountLabel("", 3)).toBeNull();
    expect(searchCountLabel("   ", 3)).toBeNull();
    expect(searchCountLabel("web", 3)).toBe("3 matches");
    expect(searchCountLabel("web", 0)).toBe("No matches");
  });
});

describe("searchHit (#8570)", () => {
  it("highlights the name when the name matched", () => {
    expect(searchHit(["Build server", "nightly"], "server")).toEqual({
      nameMatch: { start: 6, end: 12 },
      line: null,
    });
  });

  it("shows the hidden field that matched when the name did not", () => {
    // Recent sessions: "e" lists /dev/ttyUSB0 because of its serial type.
    expect(searchHit(["/dev/ttyUSB0", undefined, "serial"], "ri")).toEqual({
      nameMatch: null,
      line: { text: "serial", match: { start: 2, end: 4 } },
    });
  });

  it("takes the first other field that matched, skipping empty ones", () => {
    expect(searchHit(["Nightly", "", null, "web deploy", "web"], "web").line).toEqual({
      text: "web deploy",
      match: { start: 0, end: 3 },
    });
  });

  it("is empty without a query, fields or a match", () => {
    expect(searchHit(["Nightly"], "")).toBe(NO_SEARCH_HIT);
    expect(searchHit([], "web")).toBe(NO_SEARCH_HIT);
    expect(searchHit(["Nightly", "build"], "zzz")).toBe(NO_SEARCH_HIT);
  });
});

describe("the one search wording (#8578)", () => {
  it("says the placeholder, the no-results line and a find bar's place one way", () => {
    expect(searchPlaceholder("log entries")).toBe("Search log entries");
    expect(noResultsLabel("requests", " get ")).toBe("No requests match “get”.");
    expect(matchPositionLabel(1, 2)).toBe("1 of 2");
    expect(matchPositionLabel(1, 0)).toBe("No matches");
  });
});

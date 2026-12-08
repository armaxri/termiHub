import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FILTER_MATCH_HIGHLIGHT, paintMatch, textRangesIn } from "./textHighlight";

/** A middle-cut label: head and tail as two text nodes (#6413). */
function cutLabel(head: string, tail: string): HTMLElement {
  const label = document.createElement("span");
  const h = document.createElement("span");
  h.textContent = head;
  const t = document.createElement("span");
  t.textContent = tail;
  label.append(h, t);
  return label;
}

describe("textRangesIn (#6840)", () => {
  it("splits a match across a middle cut into one range per text node", () => {
    const label = cutLabel("Production database ", "replica");
    const ranges = textRangesIn(label, { start: 11, end: 27 });
    expect(ranges.map((r) => r.toString())).toEqual(["database ", "replica"]);
  });

  it("returns no ranges past the end of the text", () => {
    expect(textRangesIn(cutLabel("ab", "cd"), { start: 10, end: 12 })).toEqual([]);
  });
});

describe("paintMatch (#6840)", () => {
  const highlights = new Map<string, { ranges: Range[] }>();

  beforeEach(() => {
    highlights.clear();
    vi.stubGlobal(
      "Highlight",
      class {
        ranges: Range[];
        constructor(...ranges: Range[]) {
          this.ranges = ranges;
        }
      }
    );
    vi.stubGlobal("CSS", { highlights });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("merges every owner's ranges into one highlight and removes them on clear", () => {
    const a = {};
    const b = {};
    paintMatch(a, cutLabel("web-", "1"), { start: 0, end: 3 });
    paintMatch(b, cutLabel("db-", "1"), { start: 0, end: 2 });
    expect(highlights.get(FILTER_MATCH_HIGHLIGHT)?.ranges.map(String)).toEqual(["web", "db"]);

    paintMatch(a, null, null);
    expect(highlights.get(FILTER_MATCH_HIGHLIGHT)?.ranges.map(String)).toEqual(["db"]);
    paintMatch(b, null, null);
    expect(highlights.has(FILTER_MATCH_HIGHLIGHT)).toBe(false);
  });

  it("does nothing without the Custom Highlight API", () => {
    vi.unstubAllGlobals();
    vi.stubGlobal("CSS", {});
    expect(() => paintMatch({}, cutLabel("a", "b"), { start: 0, end: 1 })).not.toThrow();
  });
});

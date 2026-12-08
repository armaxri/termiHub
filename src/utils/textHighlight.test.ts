import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FILTER_MATCH_HIGHLIGHT,
  matchHiddenInHead,
  paintMatch,
  tailStartForMatch,
  textRangesIn,
} from "./textHighlight";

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

describe("tailStartForMatch (#6847)", () => {
  const name = "Production database replica in the Frankfurt datacenter";

  it("starts at the word the match begins in", () => {
    expect(tailStartForMatch(name, { start: 35, end: 44 })).toBe(35);
    expect(tailStartForMatch(name, { start: 40, end: 44 })).toBe(35);
  });

  it("is null for a match in the first word", () => {
    expect(tailStartForMatch(name, { start: 3, end: 6 })).toBeNull();
  });
});

describe("matchHiddenInHead (#6847)", () => {
  /** A head of `text` ellipsized to `right` px, its glyphs 10px wide each. */
  function head(text: string, right: number): HTMLElement {
    const el = document.createElement("span");
    el.textContent = text;
    document.body.append(el);
    Object.defineProperty(el, "scrollWidth", { configurable: true, value: text.length * 10 });
    Object.defineProperty(el, "clientWidth", { configurable: true, value: right });
    el.getBoundingClientRect = () => ({ right }) as DOMRect;
    return el;
  }

  // jsdom lays nothing out: a range's right edge is 10px per character.
  beforeEach(() => {
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value(this: Range) {
        return { right: this.endOffset * 10 } as DOMRect;
      },
    });
  });

  afterEach(() => {
    delete (Range.prototype as Partial<Range>).getBoundingClientRect;
    document.body.replaceChildren();
  });

  it("is true when the match is drawn past the room the ellipsis leaves", () => {
    expect(matchHiddenInHead(head("Production database ", 100), { start: 11, end: 19 })).toBe(true);
  });

  it("is false when the match fits before the ellipsis", () => {
    expect(matchHiddenInHead(head("Production database ", 100), { start: 0, end: 4 })).toBe(false);
  });

  it("is false when the head is not ellipsized", () => {
    expect(matchHiddenInHead(head("Prod ", 100), { start: 0, end: 4 })).toBe(false);
  });
});

/**
 * #6584: re-cutting many names at once (a sidebar dragged wider, a folder of
 * a few hundred rows) did a DOM write and then a layout read per step of each
 * name, one name after another: several forced reflows per row, per frame. A
 * batch now reads every layout it needs before it writes, so it costs a
 * fixed number of reflows however many names it cuts, and a head's fit is a
 * binary search.
 *
 * jsdom does not lay out: every code point is 6px wide, a head 70px wide at
 * x=100, its label 200px. A "reflow" is counted each time layout is read
 * after a style write, which is what forces the browser to lay out again.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeEllipsisGap, closeEllipsisGaps } from "./ellipsisGap";
import { resetTextMeasureCache } from "./textMeasure";

const CHAR = 6;
const NAME = "Production database replica in the Frankfurt datacenter rack";

let dirty = false;
let reflows = 0;
let rangeReads = 0;

/** A layout read: a reflow when a style was written since the last one. */
function read(): void {
  if (dirty) reflows += 1;
  dirty = false;
}

function rect(left: number, width: number): DOMRect {
  return { left, right: left + width, width, top: 0, bottom: 10, height: 10 } as DOMRect;
}

/** Watch the style properties a cut writes. */
const written = ["maxWidth", "minWidth", "transform"] as const;
const originals = new Map<string, PropertyDescriptor>();

class StubCanvas {
  getContext() {
    return {
      font: "",
      measureText: (text: string) => ({ width: Array.from(text).length * CHAR }),
    };
  }
}

beforeAll(() => {
  for (const prop of written) {
    const desc = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, prop);
    if (!desc?.set) throw new Error(`no setter for ${prop}`);
    originals.set(prop, desc);
    Object.defineProperty(CSSStyleDeclaration.prototype, prop, {
      ...desc,
      set(value: string) {
        dirty = true;
        desc.set?.call(this, value);
      },
    });
  }
  vi.stubGlobal("OffscreenCanvas", StubCanvas);
  Object.defineProperty(document, "fonts", {
    value: { status: "loaded", addEventListener: () => {} },
    configurable: true,
  });
});

afterAll(() => {
  for (const [prop, desc] of originals) {
    Object.defineProperty(CSSStyleDeclaration.prototype, prop, desc);
  }
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "fonts");
});

const realCreateRange = document.createRange.bind(document);

beforeEach(() => {
  resetTextMeasureCache();
  dirty = false;
  reflows = 0;
  rangeReads = 0;
  // A probe or a tail: every code point 6px wide. Appending a probe is a write.
  vi.spyOn(HTMLSpanElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLSpanElement
  ) {
    read();
    return rect(0, Array.from(this.textContent ?? "").length * CHAR);
  });
  const append = Node.prototype.appendChild;
  vi.spyOn(Node.prototype, "appendChild").mockImplementation(function <T extends Node>(
    this: Node,
    node: T
  ): T {
    dirty = true;
    return append.call(this, node) as T;
  });
  document.createRange = () => {
    let end = 0;
    return {
      setStart: () => {},
      setEnd: (_node: Node, offset: number) => {
        end = offset;
      },
      getBoundingClientRect: () => {
        read();
        rangeReads += 1;
        return rect(100, end * CHAR);
      },
    } as unknown as Range;
  };
});

afterEach(() => {
  document.createRange = realCreateRange;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

/** A layout getter that counts as a read. */
function getter(el: HTMLElement, prop: string, value: () => number): void {
  Object.defineProperty(el, prop, {
    configurable: true,
    get: () => {
      read();
      return value();
    },
  });
}

/** `count` labels whose names are cut at a word's end; returns their tails. */
function labels(count: number, headWidth = 70): HTMLElement[] {
  const tails: HTMLElement[] = [];
  for (let i = 0; i < count; i++) {
    const row = document.createElement("span");
    const head = document.createElement("span");
    head.textContent = NAME;
    head.style.fontSize = "13px";
    head.style.fontFamily = "Geist";
    const tail = document.createElement("span");
    tail.textContent = "tail";
    tail.dataset.cut = "word";
    row.append(head, tail);
    document.body.appendChild(row);
    getter(head, "scrollWidth", () => Array.from(NAME).length * CHAR);
    getter(head, "clientWidth", () => headWidth);
    getter(row, "clientWidth", () => headWidth + 130);
    head.getBoundingClientRect = () => {
      read();
      return rect(100, headWidth);
    };
    tails.push(tail);
  }
  dirty = false;
  return tails;
}

describe("closeEllipsisGaps (#6584)", () => {
  it("re-cuts 200 names with two forced reflows, not several per name", () => {
    const tails = labels(200);
    closeEllipsisGaps(tails);
    expect(reflows).toBeLessThanOrEqual(2);
    // Every head is cut at `Production` and its "…": 60px + 6px, half a pixel spare.
    for (const tail of tails) {
      expect((tail.previousElementSibling as HTMLElement).style.maxWidth).toBe("66.5px");
    }
  });

  it("costs a reflow per name or more when they are cut one at a time", () => {
    for (const tail of labels(200)) closeEllipsisGap(tail);
    expect(reflows).toBeGreaterThanOrEqual(200);
  });

  it("cuts each name as one at a time does", () => {
    const batch = labels(3);
    closeEllipsisGaps(batch);
    const single = labels(1)[0];
    reflows = 0;
    closeEllipsisGap(single);
    const width = (tail: HTMLElement) =>
      (tail.previousElementSibling as HTMLElement).style.maxWidth;
    expect(batch.map(width)).toEqual([width(single), width(single), width(single)]);
  });

  it("measures each head's fit with a binary search, not a code point at a time", () => {
    // 300px holds 49 code points and the "…": a scan measured 50 prefixes.
    const [tail] = labels(1, 300);
    closeEllipsisGap(tail);
    expect((tail.previousElementSibling as HTMLElement).style.maxWidth).not.toBe("");
    expect(rangeReads).toBeLessThan(20);
  });
});

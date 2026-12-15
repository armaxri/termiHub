/**
 * #7426: on Linux (WebKitGTK) short names were cut in their middle with room
 * to spare, `report.txt` drawn `repo…txt` in a 456px transfer pane. A head
 * sized to its text has a fractional width (37.4px); `scrollWidth` and
 * `clientWidth` are whole pixels rounded each its own way (38 in 37), so the
 * whole name read as overflowing and the cut narrowed it. The text's own
 * extent now decides. A canvas that measures another face than the page's
 * font gives no "…" width either.
 *
 * jsdom does not lay out, so the layout is stubbed: the head at x=100, its
 * text as wide as each case says.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { closeEllipsisGap, ellipsisWidthIn, headOverflows } from "./ellipsisGap";
import { resetTextMeasureCache } from "./textMeasure";

function rect(left: number, width: number): DOMRect {
  return {
    left,
    right: left + width,
    width,
    top: 0,
    bottom: 10,
    height: 10,
    x: left,
    y: 0,
  } as DOMRect;
}

const realCreateRange = document.createRange.bind(document);

afterEach(() => {
  document.createRange = realCreateRange;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "fonts");
  resetTextMeasureCache();
});

/**
 * A cut name's head and tail: the head's box `boxWidth` wide, its integer
 * widths as the engine reports them, its text `textWidth` wide.
 */
function cutName(opts: {
  head: string;
  boxWidth: number;
  textWidth: number;
  scrollWidth: number;
  clientWidth: number;
}): { head: HTMLElement; tail: HTMLElement } {
  const label = document.createElement("span");
  const head = document.createElement("span");
  head.className = "ui-truncate__head";
  head.textContent = opts.head;
  const tail = document.createElement("span");
  tail.className = "ui-truncate__tail";
  tail.dataset.cut = "word";
  tail.textContent = ".txt";
  label.append(head, tail);
  document.body.appendChild(label);
  Object.defineProperty(head, "scrollWidth", { value: opts.scrollWidth, configurable: true });
  Object.defineProperty(head, "clientWidth", { value: opts.clientWidth, configurable: true });
  head.getBoundingClientRect = () => rect(100, opts.boxWidth);
  tail.getBoundingClientRect = () => rect(100 + opts.boxWidth, 20);
  Object.defineProperty(label, "clientWidth", { value: 400, configurable: true });
  // A prefix is as wide as its share of the text.
  const length = opts.head.length;
  document.createRange = () => {
    let end = 0;
    return {
      setStart: () => {},
      setEnd: (_node: Node, offset: number) => {
        end = offset;
      },
      getBoundingClientRect: () => rect(100, (opts.textWidth * end) / length),
    } as unknown as Range;
  };
  return { head, tail };
}

describe("headOverflows (#7426)", () => {
  it("is false for a head sized to its text whose integer widths round apart", () => {
    // WebKitGTK: a 37.4px head reports 38 scrolled in 37.
    const { head } = cutName({
      head: "report",
      boxWidth: 37.4,
      textWidth: 37.4,
      scrollWidth: 38,
      clientWidth: 37,
    });
    expect(headOverflows(head)).toBe(false);
  });

  it("is true for a head whose text really reaches past its box", () => {
    const { head } = cutName({
      head: "a-much-longer-report-name",
      boxWidth: 60,
      textWidth: 150,
      scrollWidth: 150,
      clientWidth: 60,
    });
    expect(headOverflows(head)).toBe(true);
  });

  it("is false whenever the integer widths say the text fits", () => {
    const { head } = cutName({
      head: "report",
      boxWidth: 37.4,
      textWidth: 37.4,
      scrollWidth: 37,
      clientWidth: 37,
    });
    expect(headOverflows(head)).toBe(false);
  });

  it("goes by the integer widths where nothing can be measured (jsdom)", () => {
    const head = document.createElement("span");
    head.textContent = "report";
    document.body.appendChild(head);
    Object.defineProperty(head, "scrollWidth", { value: 38, configurable: true });
    Object.defineProperty(head, "clientWidth", { value: 37, configurable: true });
    expect(headOverflows(head)).toBe(true);
  });
});

describe("a whole name is never cut by rounding (#7426)", () => {
  it("leaves a head that fits its text uncut: no max-width, no shift", () => {
    const { head, tail } = cutName({
      head: "report",
      boxWidth: 37.4,
      textWidth: 37.4,
      scrollWidth: 38,
      clientWidth: 37,
    });
    closeEllipsisGap(tail);
    expect(head.style.maxWidth).toBe("");
    expect(head.style.minWidth).toBe("");
    expect(tail.style.transform).toBe("");
  });

  it("still cuts a head whose text overflows", () => {
    const { head, tail } = cutName({
      head: "Production database replica",
      boxWidth: 80,
      textWidth: 162,
      scrollWidth: 162,
      clientWidth: 80,
    });
    closeEllipsisGap(tail);
    expect(head.style.maxWidth).not.toBe("");
  });
});

describe("ellipsisWidthIn: a canvas in another font is not trusted (#7426)", () => {
  function stubCanvas(ellipsisWidth: number): void {
    class StubCanvas {
      getContext() {
        return { font: "", measureText: () => ({ width: ellipsisWidth }) };
      }
    }
    vi.stubGlobal("OffscreenCanvas", StubCanvas);
    Object.defineProperty(document, "fonts", {
      value: { status: "loaded", addEventListener: () => {} },
      configurable: true,
    });
  }

  /** A head whose laid-out "…" probe is 7.328px wide. */
  function headWithFont(fontFamily: string): HTMLElement {
    const head = document.createElement("span");
    head.style.fontFamily = fontFamily;
    head.style.fontSize = "13px";
    document.body.appendChild(head);
    vi.spyOn(HTMLSpanElement.prototype, "getBoundingClientRect").mockImplementation(() =>
      rect(0, 7.328)
    );
    return head;
  }

  it("takes the shaped '…' when it is a fraction of a pixel wider (#6484)", () => {
    stubCanvas(7.43);
    const head = headWithFont("Geist-a");
    expect(ellipsisWidthIn(head)).toBeCloseTo(7.4375, 4);
  });

  it("keeps the laid-out '…' when the canvas measures a wider fallback face", () => {
    stubCanvas(13);
    const head = headWithFont("Geist-b");
    expect(ellipsisWidthIn(head)).toBeCloseTo(7.328, 4);
  });
});

/**
 * #6405: the "…" of an ellipsized head ends short of the head's box by up to a
 * character; the tail is shifted back over that blank space. jsdom does not
 * lay out, so the layout the browser would produce is stubbed: every
 * character 6px wide, the head 50px wide.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { closeEllipsisGap, ellipsisGap } from "./ellipsisGap";

const CHAR = 6;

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

/** A head 50px wide at x=100 holding `text`, and a tail after it. */
function label(text: string, headWidth = 50): { head: HTMLElement; tail: HTMLElement } {
  const row = document.createElement("span");
  const head = document.createElement("span");
  head.textContent = text;
  const tail = document.createElement("span");
  tail.textContent = "tail";
  row.append(head, tail);
  document.body.appendChild(row);
  const natural = Array.from(text).length * CHAR;
  Object.defineProperty(head, "scrollWidth", { value: natural, configurable: true });
  Object.defineProperty(head, "clientWidth", { value: headWidth, configurable: true });
  head.getBoundingClientRect = () => rect(100, headWidth);
  return { head, tail };
}

const realCreateRange = document.createRange.bind(document);

afterEach(() => {
  document.createRange = realCreateRange;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function stubLayout(): void {
  // The "…" probe (a span appended to the head) is one character wide.
  vi.spyOn(HTMLSpanElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLSpanElement
  ) {
    return rect(0, Array.from(this.textContent ?? "").length * CHAR);
  });
  document.createRange = () => {
    let end = 0;
    return {
      setStart: () => {},
      setEnd: (_node: Node, offset: number) => {
        end = offset;
      },
      getBoundingClientRect: () => rect(100, end * CHAR),
    } as unknown as Range;
  };
}

describe("ellipsisGap (#6405)", () => {
  it("is the room the browser leaves after the last whole character and the …", () => {
    stubLayout();
    const { head } = label("Production database replica ");
    // 50px box, 6px "…": 44px of text room holds 7 characters (42px); 2px stay blank.
    head.getBoundingClientRect = () => rect(100, 50);
    expect(ellipsisGap(head)).toBeCloseTo(2);
  });

  it("is zero for a head that is not cut", () => {
    stubLayout();
    const { head } = label("short", 50);
    Object.defineProperty(head, "scrollWidth", { value: 30, configurable: true });
    expect(ellipsisGap(head)).toBe(0);
  });

  it("is zero for a head narrower than the … itself", () => {
    stubLayout();
    const { head } = label("Production database replica ", 4);
    expect(ellipsisGap(head)).toBe(0);
  });

  it("moves the tail back over the gap, and clears the shift without one", () => {
    stubLayout();
    const { head, tail } = label("Production database replica ");
    closeEllipsisGap(tail);
    expect(tail.style.transform).toBe("translateX(-2px)");
    Object.defineProperty(head, "scrollWidth", { value: 10, configurable: true });
    closeEllipsisGap(tail);
    expect(tail.style.transform).toBe("");
  });

  it("does nothing where nothing is laid out (jsdom)", () => {
    const row = document.createElement("span");
    const head = document.createElement("span");
    head.textContent = "Production database replica ";
    const tail = document.createElement("span");
    row.append(head, tail);
    document.body.appendChild(row);
    closeEllipsisGap(tail);
    expect(tail.style.transform).toBe("");
  });
});

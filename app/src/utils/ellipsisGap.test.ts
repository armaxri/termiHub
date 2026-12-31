/**
 * #6405: the "…" of an ellipsized head ends short of the head's box by up to a
 * character; the tail is shifted back over that blank space. jsdom does not
 * lay out, so the layout the browser would produce is stubbed: every
 * character 6px wide, the head 50px wide.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import {
  closeEllipsisGap,
  cutNameMinWidth,
  ellipsisGap,
  headTooNarrowForEllipsis,
  minHeadEnd,
  snapHeadEnd,
} from "./ellipsisGap";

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

describe("snapHeadEnd: a name's head ends at a word (#6413)", () => {
  const cutAt = (text: string, fits: number) => text.slice(0, snapHeadEnd(text, fits));

  it("moves a mid-word cut back to the end of the word", () => {
    expect(cutAt("Edge gateway in the Frankfurt datacenter rack", 14)).toBe("Edge gateway");
    expect(cutAt("Edge gateway in the Frankfurt datacenter rack", 11)).toBe("Edge");
    expect(cutAt("api.staging.example.com/v2", 14)).toBe("api.staging");
    expect(cutAt("a-workspace-with-a-reasonably-", 20)).toBe("a-workspace-with-a");
  });

  it("drops the space before the ellipsis", () => {
    expect(cutAt("Production database replica", 11)).toBe("Production");
  });

  it("never keeps less than the first word, or six characters", () => {
    expect(cutAt("Deploy staging", 4)).toBe("Deploy");
    expect(minHeadEnd("Edge gateway")).toBe(4);
    expect(minHeadEnd("a-workspace-with-a-reasonably-long-name")).toBe(6);
  });

  it("keeps a cut that has no word end within reach", () => {
    expect(cutAt("Supercalifragilisticexpialidocious and more", 20)).toBe("Supercalifragilistic");
  });
});

describe("a name's head squeezed below its snapped width (#6484)", () => {
  it("is cut again at the width the row really gave it, so no gap opens", () => {
    stubLayout();
    const { head, tail } = label("Production database replica ", 70);
    tail.dataset.cut = "word";
    Object.defineProperty(head.parentElement!, "clientWidth", { value: 200 });
    // 70px fits `Production` (60px) and "…" (6px); once narrowed, the flex row
    // gives the head 65.9px, a fraction short of the 66px those need, and the
    // browser would draw `Productio…` with the width of `n` blank after it.
    head.getBoundingClientRect = () => rect(100, head.style.maxWidth ? 65.9 : 70);
    closeEllipsisGap(tail);
    expect(head.style.maxWidth).toBe("60px");
    expect(head.style.minWidth).toBe("");
  });

  it("keeps the snapped width when the row gives the head all of it", () => {
    stubLayout();
    const { head, tail } = label("Production database replica ", 70);
    tail.dataset.cut = "word";
    Object.defineProperty(head.parentElement!, "clientWidth", { value: 200 });
    head.getBoundingClientRect = () => rect(100, head.style.maxWidth ? 66.5 : 70);
    closeEllipsisGap(tail);
    expect(head.style.maxWidth).toBe("66.5px");
  });
});

describe("cutNameMinWidth (#6452)", () => {
  function label(head: string, tail?: string, tailWidth = 0): HTMLElement {
    const el = document.createElement("span");
    const h = document.createElement("span");
    h.className = "ui-truncate__head";
    h.textContent = head;
    el.appendChild(h);
    if (tail !== undefined) {
      const t = document.createElement("span");
      t.textContent = tail;
      t.getBoundingClientRect = () => ({ width: tailWidth }) as DOMRect;
      el.appendChild(t);
    }
    document.body.appendChild(el);
    return el;
  }

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("is 0 for a name that is not cut", () => {
    const el = document.createElement("span");
    el.textContent = "Main";
    expect(cutNameMinWidth(el)).toBe(0);
    expect(cutNameMinWidth(label("Production"))).toBe(0);
  });

  it("is 0 when the tail cannot be measured (no layout)", () => {
    expect(cutNameMinWidth(label("Production database ", "datacenter A"))).toBe(0);
  });

  it("keeps the whole tail plus a few head characters and the ellipsis", () => {
    const probes: string[] = [];
    const proto = HTMLElement.prototype;
    const original = proto.getBoundingClientRect;
    const spy = vi.spyOn(proto, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement
    ) {
      if (this.style.position === "absolute") {
        probes.push(this.textContent ?? "");
        return { width: 30 } as DOMRect;
      }
      return original.call(this);
    });
    const width = cutNameMinWidth(label("Production database ", "datacenter A", 70));
    spy.mockRestore();
    expect(probes).toEqual(["Pr…"]);
    expect(width).toBe(101);
  });
});

describe("a head too narrow for its first character and … (#7247)", () => {
  // 6px characters and a 6px "…": "p…" needs 12px.
  it("is detected only when the head is cut and under its first character and …", () => {
    stubLayout();
    expect(headTooNarrowForEllipsis(label("pr-file-", 10).head)).toBe(true);
    expect(headTooNarrowForEllipsis(label("pr-file-", 12).head)).toBe(false);
    const whole = label("p", 10).head;
    expect(headTooNarrowForEllipsis(whole)).toBe(false);
  });

  it("is never detected where nothing is laid out (jsdom)", () => {
    const head = document.createElement("span");
    head.textContent = "pr-file-";
    document.body.appendChild(head);
    expect(headTooNarrowForEllipsis(head)).toBe(false);
  });

  it("marks an opted-in head to draw … alone and starts the tail right after it", () => {
    stubLayout();
    const { head, tail } = label("pr-file-", 10);
    tail.dataset.bareHead = "ellipsis";
    closeEllipsisGap(tail);
    expect(head.hasAttribute("data-ellipsis-only")).toBe(true);
    // The head keeps the "…"'s width, so the "…" is never clipped.
    expect(head.style.minWidth).toBe("6px");
    // "…" ends 6px into the 10px head: the tail moves back over the other 4px.
    expect(tail.style.transform).toBe("translateX(-4px)");

    // Room for "pr…" again: the browser draws it, the mark goes.
    head.getBoundingClientRect = () => rect(100, 20);
    Object.defineProperty(head, "clientWidth", { value: 20, configurable: true });
    closeEllipsisGap(tail);
    expect(head.hasAttribute("data-ellipsis-only")).toBe(false);
    expect(head.style.minWidth).toBe("");
  });

  it("leaves a head alone whose tail does not opt in", () => {
    stubLayout();
    const { head, tail } = label("pr-file-", 10);
    closeEllipsisGap(tail);
    expect(head.hasAttribute("data-ellipsis-only")).toBe(false);
    expect(head.style.minWidth).toBe("");
  });
});

describe("a name's head squeezed below its first character and … (#9979)", () => {
  it("draws … alone instead of a stray glyph, and never narrower than that …", () => {
    stubLayout();
    // The tail took the label: the row gives the head 4px, less than "b…".
    const { head, tail } = label("build-", 4);
    tail.dataset.cut = "word";
    Object.defineProperty(head.parentElement!, "clientWidth", { value: 40, configurable: true });
    closeEllipsisGap(tail);
    expect(head.hasAttribute("data-ellipsis-only")).toBe(true);
    expect(head.style.minWidth).toBe("6px");

    // Room for `build…` again: the browser draws it, the mark goes.
    head.getBoundingClientRect = () => rect(100, 40);
    Object.defineProperty(head, "clientWidth", { value: 40, configurable: true });
    Object.defineProperty(head.parentElement!, "clientWidth", { value: 200 });
    closeEllipsisGap(tail);
    expect(head.hasAttribute("data-ellipsis-only")).toBe(false);
  });

  it("leaves a word-cut head alone that has room for its start and …", () => {
    stubLayout();
    const { head, tail } = label("Production database replica ", 70);
    tail.dataset.cut = "word";
    Object.defineProperty(head.parentElement!, "clientWidth", { value: 200 });
    closeEllipsisGap(tail);
    expect(head.hasAttribute("data-ellipsis-only")).toBe(false);
  });
});

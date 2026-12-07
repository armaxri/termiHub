/**
 * #6584: text is measured with a canvas cached per font where it matches the
 * page, so measuring a label's text no longer lays out a probe (a forced
 * reflow) per call. jsdom has no canvas and no fonts: both are stubbed, the
 * page laying out every code point 6px wide.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { domTextWidthIn, resetTextMeasureCache, textMeasurer, textWidthIn } from "./textMeasure";

const CHAR = 6;
/** The canvas's advance per code point; its widths are a hair under the page's, as Chromium's. */
let canvasChar = CHAR;
let canvases = 0;
const fontListeners: (() => void)[] = [];
const fonts = {
  status: "loaded",
  addEventListener: (_type: string, listener: () => void) => fontListeners.push(listener),
};

class StubCanvas {
  constructor() {
    canvases += 1;
  }
  getContext() {
    return {
      font: "",
      letterSpacing: "0px",
      measureText: (text: string) => ({ width: Array.from(text).length * canvasChar - 0.004 }),
    };
  }
}

const probes: string[] = [];

beforeAll(() => {
  vi.stubGlobal("OffscreenCanvas", StubCanvas);
  Object.defineProperty(document, "fonts", { value: fonts, configurable: true });
});

afterAll(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "fonts");
});

beforeEach(() => {
  resetTextMeasureCache();
  canvasChar = CHAR;
  canvases = 0;
  fonts.status = "loaded";
  probes.length = 0;
  vi.restoreAllMocks();
  // The probe span: every code point 6px wide, like the page.
  vi.spyOn(HTMLSpanElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLSpanElement
  ) {
    probes.push(this.textContent ?? "");
    return { width: Array.from(this.textContent ?? "").length * CHAR } as DOMRect;
  });
  document.body.innerHTML = "";
});

/** A label in the UI font. */
function label(style: Partial<CSSStyleDeclaration> = {}): HTMLElement {
  const el = document.createElement("span");
  Object.assign(el.style, { fontSize: "13px", fontFamily: "Geist", ...style });
  document.body.appendChild(el);
  return el;
}

describe("textMeasurer (#6584)", () => {
  it("measures with the canvas once the font matches the page, rounded up to 1/64 px", () => {
    const el = label();
    const measure = textMeasurer(el);
    // One probe: the font's reference string, checked once.
    expect(probes).toHaveLength(1);
    probes.length = 0;
    expect(measure("Production")).toBe(60);
    expect(measure("Production database")).toBe(19 * CHAR);
    expect(textWidthIn(el, "…")).toBe(CHAR);
    expect(probes).toEqual([]);
    expect(canvases).toBe(1);
  });

  it("agrees with the probe for the same text", () => {
    const el = label();
    for (const text of ["Kubernetes exec", "api.staging.example.com/v2", "Pr…", "naïve café"]) {
      expect(textWidthIn(el, text)).toBe(domTextWidthIn(el, text));
    }
  });

  it("keeps the probe for text a fallback font draws (Japanese)", () => {
    const el = label();
    textMeasurer(el);
    probes.length = 0;
    textWidthIn(el, "日本語テスト");
    expect(probes).toEqual(["日本語テスト"]);
  });

  it("keeps the probe for a font whose canvas does not match the page", () => {
    canvasChar = CHAR + 0.1;
    const el = label();
    textMeasurer(el);
    probes.length = 0;
    expect(textWidthIn(el, "Production")).toBe(60);
    expect(probes).toEqual(["Production"]);
  });

  it("keeps the probe for a font the canvas cannot describe", () => {
    const el = label({ textTransform: "uppercase" });
    expect(textWidthIn(el, "Production")).toBe(60);
    expect(probes).toEqual(["Production"]);
    expect(canvases).toBe(0);
  });

  it("keeps the probe while a font is loading, and forgets widths once one loaded", () => {
    fonts.status = "loading";
    const el = label();
    textWidthIn(el, "Production");
    expect(probes).toEqual(["Production"]);
    expect(canvases).toBe(0);

    fonts.status = "loaded";
    textWidthIn(el, "Production");
    expect(canvases).toBe(1);
    for (const listener of fontListeners) listener();
    textWidthIn(el, "Production");
    expect(canvases).toBe(2);
  });
});

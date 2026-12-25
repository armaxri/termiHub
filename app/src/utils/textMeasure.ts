/**
 * Text widths without a reflow (#6584).
 *
 * Measuring a label's text by laying out a hidden probe `<span>` in it is a
 * DOM write followed by a layout read: one forced reflow per call. A list of
 * cut names measured one after another paid several per row, per frame, while
 * a sidebar was dragged. A canvas shapes text the way the page does, so the
 * width of a probe is its canvas advance rounded up to a layout unit (1/64 px)
 * — exactly, for the bundled UI font (tests/visual/textMeasure.spec.ts). It is
 * used where that holds:
 *
 * - text in Latin script and common punctuation only: a glyph the font lacks
 *   is drawn from a fallback font, which a canvas may pick differently
 *   (Japanese measured 0.7px wider in a canvas than in the page);
 * - a font the canvas can describe (no `text-transform`, font features or
 *   word spacing; letter-spacing only where the canvas supports it);
 * - once the fonts have loaded, and only for a font whose canvas width of a
 *   reference string matches its probe's (checked once per font), so an
 *   engine that shapes a canvas differently keeps the probe.
 *
 * Everything else is measured with the probe, as before.
 */

import { layoutRectOf } from "./interfaceZoom";

/** One CSS pixel in layout units: the browser lays boxes out in 1/64 px. */
const LAYOUT_UNIT = 64;

/** `px` rounded up to the next layout unit (1/64 px). */
export function ceilToLayoutUnit(px: number): number {
  return Math.ceil(px * LAYOUT_UNIT - 1e-6) / LAYOUT_UNIT;
}

/**
 * The width of `text` laid out in a hidden probe in `el` (one forced reflow),
 * in layout px like a canvas advance and `clientWidth` (#8738): the rect is
 * viewport px, which the interface zoom scales.
 */
export function domTextWidthIn(el: HTMLElement, text: string): number {
  const probe = document.createElement("span");
  probe.textContent = text;
  probe.style.cssText =
    "position:absolute;visibility:hidden;white-space:pre;left:0;top:0;pointer-events:none";
  el.appendChild(probe);
  const width = layoutRectOf(probe).width;
  probe.remove();
  return width;
}

/** Code point ranges of {@link isCanvasText}, inclusive. */
const CANVAS_RANGES: readonly (readonly [number, number])[] = [
  [0x20, 0x7e],
  [0xa0, 0x24f],
  [0x2010, 0x2027],
  [0x2030, 0x205e],
  [0x20ac, 0x20ac],
  [0x2122, 0x2122],
];

/**
 * Whether a canvas measures `text` as the page lays it out: printable Latin
 * (Basic, Latin-1, Extended-A and -B) and general punctuation only, which
 * the UI font draws itself.
 */
function isCanvasText(text: string): boolean {
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    if (!CANVAS_RANGES.some(([lo, hi]) => c >= lo && c <= hi)) return false;
  }
  return true;
}

/** A string with the glyphs, kerning pairs and punctuation names use. */
const REFERENCE = "Production db-replica_01.example/v2 (WAVE) Kubernetes … 0123456789";

/** A probe and a canvas agree within this: the probe is in layout units. */
const AGREE = 1 / (LAYOUT_UNIT * 2);

/** How many widths a font keeps before its cache starts over. */
const MAX_WIDTHS = 4096;

/** A font's canvas, and whether it measures as the page lays out. */
interface FontEntry {
  ctx: OffscreenCanvasRenderingContext2D;
  /** Whether the canvas matches the probe; unknown until checked. */
  agrees?: boolean;
  widths: Map<string, number>;
}

const fonts = new Map<string, FontEntry>();
let fontsHooked = false;

/** A face loading later changes widths measured in its fallback: forget them. */
function hookFontLoads(): void {
  if (fontsHooked) return;
  fontsHooked = true;
  document.fonts?.addEventListener?.("loadingdone", resetTextMeasureCache);
}

/** A font as a canvas sets it, and the key its widths are cached by. */
interface CanvasFont {
  key: string;
  font: string;
  letterSpacing: string;
}

/** A computed style value that is its initial one (or unknown: jsdom). */
function isInitial(value: string | undefined, ...initial: string[]): boolean {
  return !value || initial.includes(value);
}

/** The canvas font of `style`, or `null` when a canvas cannot draw it alike. */
function canvasFont(style: CSSStyleDeclaration): CanvasFont | null {
  if (!isInitial(style.textTransform, "none")) return null;
  if (!isInitial(style.fontFeatureSettings, "normal")) return null;
  if (!isInitial(style.fontVariationSettings, "normal")) return null;
  if (!isInitial(style.fontVariantCaps, "normal")) return null;
  if (!isInitial(style.fontVariantLigatures, "normal")) return null;
  if (!isInitial(style.fontVariantNumeric, "normal")) return null;
  if (!isInitial(style.fontVariantEastAsian, "normal")) return null;
  if (!isInitial(style.fontKerning, "auto", "normal")) return null;
  if (!isInitial(style.fontStretch, "normal", "100%")) return null;
  if (!isInitial(style.wordSpacing, "normal", "0px")) return null;
  if (!isInitial(style.textRendering, "auto")) return null;
  if (!style.fontSize || !style.fontFamily) return null;
  const letterSpacing = isInitial(style.letterSpacing, "normal") ? "0px" : style.letterSpacing;
  const font = `${style.fontStyle || "normal"} ${style.fontWeight || "400"} ${style.fontSize} ${style.fontFamily}`;
  return { key: `${font}|${letterSpacing}`, font, letterSpacing };
}

/** The canvas entry for a font, or `null` without a canvas that can draw it. */
function fontEntry({ key, font, letterSpacing }: CanvasFont): FontEntry | null {
  const known = fonts.get(key);
  if (known) return known;
  if (typeof OffscreenCanvas === "undefined") return null;
  const ctx = new OffscreenCanvas(1, 1).getContext("2d");
  if (!ctx) return null;
  ctx.font = font;
  if (letterSpacing !== "0px") {
    // An engine without canvas letter-spacing would measure it without.
    if (!("letterSpacing" in ctx)) return null;
    (ctx as { letterSpacing: string }).letterSpacing = letterSpacing;
  }
  const entry: FontEntry = { ctx, widths: new Map() };
  fonts.set(key, entry);
  return entry;
}

/** A function measuring text in one element's font. */
export type TextMeasure = (text: string) => number;

/**
 * Measure text in `el`'s font (and letter-spacing), in CSS pixels, as a
 * probe laid out in `el` would be: with a canvas where it matches the page,
 * else with the probe. The style is read once, so measure many strings with
 * one measurer.
 */
export function textMeasurer(el: HTMLElement): TextMeasure {
  const dom: TextMeasure = (text) => domTextWidthIn(el, text);
  if (typeof OffscreenCanvas === "undefined") return dom;
  // A font still loading measures in its fallback, in a canvas and the page alike.
  if (typeof document === "undefined" || document.fonts?.status !== "loaded") return dom;
  hookFontLoads();
  const font = canvasFont(getComputedStyle(el));
  if (!font) return dom;
  const entry = fontEntry(font);
  if (!entry) return dom;
  const canvas: TextMeasure = (text) => {
    let width = entry.widths.get(text);
    if (width === undefined) {
      width = ceilToLayoutUnit(entry.ctx.measureText(text).width);
      if (entry.widths.size >= MAX_WIDTHS) entry.widths.clear();
      entry.widths.set(text, width);
    }
    return width;
  };
  if (entry.agrees === undefined) {
    entry.agrees = Math.abs(canvas(REFERENCE) - dom(REFERENCE)) <= AGREE;
  }
  if (!entry.agrees) return dom;
  return (text) => (isCanvasText(text) ? canvas(text) : dom(text));
}

/** The width of `text` in `el`'s font (and letter-spacing), in CSS pixels. */
export function textWidthIn(el: HTMLElement, text: string): number {
  return textMeasurer(el)(text);
}

/** Forget every font's canvas and widths: a face loaded, or a test starts over. */
export function resetTextMeasureCache(): void {
  fonts.clear();
}

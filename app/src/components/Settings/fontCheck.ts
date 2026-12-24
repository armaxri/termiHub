/**
 * Font family checks for Settings ▸ Appearance (#6525): which family the
 * terminal really renders with for a font family setting, and whether that
 * family is monospace. The page uses the result to warn when a typed font is
 * not installed or would misalign columns.
 *
 * The decision logic is pure and takes a {@link FontProbe}; the browser probe
 * ({@link createBrowserFontProbe}) measures text on a canvas, so tests can feed
 * a fake probe without a canvas.
 */

import { terminalFontFamily } from "@/components/Terminal/terminalDefaults";
import { quoteName } from "@/utils/joinWords";

/** Answers questions about one font family in the running webview. */
export interface FontProbe {
  /** Whether `family` is installed or bundled, so the webview can draw with it. */
  isAvailable(family: string): boolean;
  /** Whether every glyph of `family` has the same advance width. */
  isMonospace(family: string): boolean;
}

/** CSS generic families: always available, resolved by the platform. */
const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "math",
  "emoji",
  "fangsong",
]);

/** Generic families whose glyphs are monospace by definition. */
const MONOSPACE_GENERICS = new Set(["monospace", "ui-monospace"]);

/** Whether `family` is a CSS generic family keyword. */
export function isGenericFamily(family: string): boolean {
  return GENERIC_FAMILIES.has(family.toLowerCase());
}

/**
 * Split a CSS font list into family names, without quotes. Commas inside
 * quotes do not split; empty entries are dropped.
 */
export function parseFontFamilyList(list: string | undefined): string[] {
  if (!list) return [];
  const families: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const ch of list) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === ",") {
      families.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  families.push(current);
  return families.map((f) => f.trim().replace(/\s+/g, " ")).filter((f) => f.length > 0);
}

/** Quote a family name for use in a CSS `font` value (generics stay bare). */
export function cssFamily(family: string): string {
  if (isGenericFamily(family)) return family;
  // eslint-disable-next-line copy/copy-style -- CSS font-family quoting, not copy
  return `"${family.replace(/["\\]/g, "\\$&")}"`;
}

/** What the terminal renders with for a font family setting. */
export interface FontResolution {
  /** The first family the user typed, or `null` for the default chain. */
  requested: string | null;
  /** The family the terminal actually draws with. */
  effective: string;
  /** True when the user typed a family that is not available. */
  requestedMissing: boolean;
  /** Whether {@link FontResolution.effective} is monospace. */
  monospace: boolean;
}

/**
 * Resolve a font family setting the way the terminal does: walk the user's
 * list followed by the default chain ({@link terminalFontFamily}) and take the
 * first available family.
 */
export function resolveFontSetting(setting: string | undefined, probe: FontProbe): FontResolution {
  const requested = parseFontFamilyList(setting)[0] ?? null;
  const chain = parseFontFamilyList(terminalFontFamily(setting));
  const effective =
    chain.find((family) => isGenericFamily(family) || probe.isAvailable(family)) ?? "monospace";
  const lower = effective.toLowerCase();
  const monospace = MONOSPACE_GENERICS.has(lower)
    ? true
    : isGenericFamily(effective)
      ? false
      : probe.isMonospace(effective);
  return {
    requested,
    effective,
    requestedMissing: requested !== null && requested !== effective,
    monospace,
  };
}

/** How a family is named in a warning. */
function familyLabel(family: string): string {
  const lower = family.toLowerCase();
  if (MONOSPACE_GENERICS.has(lower)) return "the system monospace font";
  if (isGenericFamily(family)) return `the system ${lower} font`;
  return quoteName(family);
}

/** The inline warnings for a resolution, most important first. */
export function fontWarnings(resolution: FontResolution): string[] {
  const warnings: string[] = [];
  if (resolution.requestedMissing && resolution.requested) {
    warnings.push(
      `${quoteName(resolution.requested)} isn't installed — using ${familyLabel(resolution.effective)}.`
    );
  }
  if (!resolution.monospace) {
    warnings.push("Not a monospace font — columns may not line up.");
  }
  return warnings;
}

/** Size the probe measures at: large, so a width difference is never rounding. */
const PROBE_SIZE = "72px";
/** A sample with narrow and wide glyphs, so a substituted face changes its width. */
const PROBE_TEXT = "mmmmmmmmmmlli1WW@#0Oo";
/** Bases a missing family falls back to; a real family differs from at least one. */
const PROBE_BASES = ["monospace", "serif", "sans-serif"];

/** Measures the advance width of `text` in a CSS `font` value. */
export type TextMeasurer = (text: string, font: string) => number;

/**
 * A probe built on a text measurer and the set of `@font-face` families the
 * app bundles. A bundled family counts as available even before it loads,
 * because its face may not have been fetched yet when the page first renders.
 */
export function createMeasuringProbe(
  measure: TextMeasurer,
  bundledFamilies: () => ReadonlySet<string>
): FontProbe {
  return {
    isAvailable(family) {
      if (isGenericFamily(family)) return true;
      if (bundledFamilies().has(family.toLowerCase())) return true;
      return PROBE_BASES.some(
        (base) =>
          measure(PROBE_TEXT, `${PROBE_SIZE} ${cssFamily(family)}, ${base}`) !==
          measure(PROBE_TEXT, `${PROBE_SIZE} ${base}`)
      );
    },
    isMonospace(family) {
      const font = `${PROBE_SIZE} ${cssFamily(family)}, monospace`;
      const narrow = measure("iiiiiiiiii", font);
      const wide = measure("WWWWWWWWWW", font);
      return Math.abs(narrow - wide) <= Math.max(narrow, wide) * 0.01;
    },
  };
}

/** The lower-cased families registered with `@font-face` in this document. */
function documentFontFaces(): ReadonlySet<string> {
  const families = new Set<string>();
  if (typeof document === "undefined" || !document.fonts) return families;
  document.fonts.forEach((face) => {
    families.add(face.family.replace(/^["']|["']$/g, "").toLowerCase());
  });
  return families;
}

/**
 * A probe for the running webview, or `null` when there is no canvas (the
 * unit-test DOM), in which case the page shows no warnings.
 */
export function createBrowserFontProbe(): FontProbe | null {
  if (typeof document === "undefined") return null;
  // jsdom has no canvas; its getContext stub logs an error, so skip it there.
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) return null;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = document.createElement("canvas").getContext("2d");
  } catch {
    return null;
  }
  if (!ctx) return null;
  const context = ctx;
  const measure: TextMeasurer = (text, font) => {
    context.font = font;
    return context.measureText(text).width;
  };
  return createMeasuringProbe(measure, documentFontFaces);
}

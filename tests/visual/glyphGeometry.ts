/**
 * Ink geometry of a painted terminal row (#6380).
 *
 * The analysis behind the terminal glyph grade: given the device pixels of one
 * painted cell row, the cell width and the theme background, it measures how
 * much ink each cell carries and how far that ink spreads, so a grade can say
 * "the hyphen fills the whole cell and runs into its neighbours" or "the colon
 * carries less ink than a single period" without a reference image.
 *
 * Pure (no DOM, no Playwright) so the same code reads a screenshot taken by
 * the visual lane and the user's own screenshot in the analyser's self-test.
 * The system lane's Python twin is `termihub_harness.glyph_geometry`.
 */

/** One row of device pixels: RGBA, `width` x `height`, row-major. */
export interface RowPixels {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

/** A column counts as ink when its strongest pixel reaches this coverage. */
export const INK_COLUMN = 0.35;

/** What the grade measured for one cell. */
export interface CellInk {
  index: number;
  char: string;
  /** Summed ink coverage (0..1 per pixel) over the cell. */
  mass: number;
  /** Ink columns of the glyph inside its cell: those of the run through its strongest column. */
  inkColumns: number;
  /**
   * The glyph's ink width over the cell width: the run's columns weighted by
   * their coverage, so a stroke the DOM renderer places at a fractional pixel
   * offset (two half-lit edge columns) counts as the width it really paints.
   */
  widthRatio: number;
  /** Whether that run is also a neighbouring glyph's (no blank column between). */
  touchesNeighbour: boolean;
}

/** Below this channel distance from the background the row is taken as unpainted. */
export const MIN_TEXT_CONTRAST = 64;

/** The graded row shows no text yet (the renderer has not painted it). */
export class UnpaintedRowError extends Error {}

/** The coverage (0..1) of every pixel: its distance from the background over the row peak. */
function coverage(row: RowPixels, bg: [number, number, number]): Float32Array {
  const out = new Float32Array(row.width * row.height);
  let peak = 0;
  for (let i = 0; i < out.length; i++) {
    const p = i * 4;
    // Mean over the channels: the subpixel (ClearType) colour fringes at a
    // glyph's edge move one channel a lot and the others little.
    const d =
      (Math.abs(row.data[p] - bg[0]) +
        Math.abs(row.data[p + 1] - bg[1]) +
        Math.abs(row.data[p + 2] - bg[2])) /
      3;
    out[i] = d;
    if (d > peak) peak = d;
  }
  if (peak < MIN_TEXT_CONTRAST) {
    throw new UnpaintedRowError(`the row has no text (peak contrast ${peak.toFixed(0)})`);
  }
  for (let i = 0; i < out.length; i++) out[i] /= peak;
  return out;
}

/**
 * Measure every cell of `text` painted from the row's left edge.
 *
 * `cellWidth` is in device pixels and may be fractional (the WebGL renderer
 * floors it per device pixel ratio; the DOM renderer does not have to).
 */
export function measureRow(
  row: RowPixels,
  text: string,
  cellWidth: number,
  bg: [number, number, number]
): CellInk[] {
  const cov = coverage(row, bg);
  const colMax = new Float32Array(row.width);
  for (let y = 0; y < row.height; y++) {
    for (let x = 0; x < row.width; x++) {
      const v = cov[y * row.width + x];
      if (v > colMax[x]) colMax[x] = v;
    }
  }
  // Contiguous runs of ink columns. A glyph's ink is the run through its
  // strongest column, so a neighbour's stroke that overhangs into the cell
  // (an `x`, a `/`) is not counted as this glyph's ink; two glyphs touch when
  // their strongest columns lie in the same run (no blank column between).
  const runOf = new Int32Array(row.width).fill(-1);
  for (let x = 0, runs = 0; x < row.width; x++) {
    if (colMax[x] < INK_COLUMN) continue;
    runOf[x] = x > 0 && runOf[x - 1] >= 0 ? runOf[x - 1] : runs++;
  }
  const bounds = (i: number): [number, number] => [
    Math.round(i * cellWidth),
    Math.min(row.width, Math.round((i + 1) * cellWidth)),
  ];
  // The run through each non-space cell's strongest column (-1: no ink).
  const cores = Array.from(text, (ch, i) => {
    const [left, right] = bounds(i);
    if (ch === " " || left >= right) return -1;
    let peak = left;
    for (let x = left; x < right; x++) if (colMax[x] > colMax[peak]) peak = x;
    return runOf[peak];
  });
  const cells: CellInk[] = [];
  for (let i = 0; i < text.length; i++) {
    const [left, right] = bounds(i);
    const run = cores[i];
    let mass = 0;
    let inkColumns = 0;
    let inkWidth = 0;
    for (let x = left; x < right; x++) {
      for (let y = 0; y < row.height; y++) mass += cov[y * row.width + x];
      if (run >= 0 && runOf[x] === run) {
        inkColumns++;
        inkWidth += colMax[x];
      }
    }
    const touchesNeighbour = run >= 0 && (cores[i - 1] === run || cores[i + 1] === run);
    cells.push({
      index: i,
      char: text[i],
      mass,
      inkColumns,
      widthRatio: inkWidth / cellWidth,
      touchesNeighbour,
    });
  }
  return cells;
}

/** The verdicts the grade asserts, with the numbers behind them. */
export interface GlyphVerdict {
  /** Widest hyphen ink as a fraction of its cell. */
  hyphenWidthRatio: number;
  /** Hyphens whose ink runs into a neighbouring glyph. */
  touchingHyphens: number[];
  /** Lightest colon's ink over the mean ink of a single period. */
  colonToPeriod: number;
  failures: string[];
}

/** A hyphen must leave clear space in its cell (an en dash fills it). */
export const MAX_HYPHEN_WIDTH = 0.6;
/** A colon's two dots together must carry at least one period's ink. */
export const MIN_COLON_TO_PERIOD = 1.0;

/** Grade `-` and `:` in a measured row (the row must contain both, and `.`). */
export function gradeGlyphs(cells: CellInk[]): GlyphVerdict {
  const hyphens = cells.filter((c) => c.char === "-");
  const colons = cells.filter((c) => c.char === ":");
  const periods = cells.filter((c) => c.char === ".");
  if (!hyphens.length || !colons.length || !periods.length) {
    throw new Error("the graded row needs at least one '-', ':' and '.'");
  }
  const hyphenWidthRatio = Math.max(...hyphens.map((c) => c.widthRatio));
  const touchingHyphens = hyphens.filter((c) => c.touchesNeighbour).map((c) => c.index);
  const period = periods.reduce((s, c) => s + c.mass, 0) / periods.length;
  const colonToPeriod = Math.min(...colons.map((c) => c.mass)) / period;
  const failures: string[] = [];
  if (hyphenWidthRatio >= MAX_HYPHEN_WIDTH) {
    failures.push(
      `a hyphen's ink spans ${(hyphenWidthRatio * 100).toFixed(0)}% of its cell ` +
        `(limit ${MAX_HYPHEN_WIDTH * 100}%): it reads as a dash`
    );
  }
  if (touchingHyphens.length) {
    failures.push(`hyphens at columns ${touchingHyphens.join(", ")} run into their neighbours`);
  }
  if (colonToPeriod < MIN_COLON_TO_PERIOD) {
    failures.push(
      `a colon carries ${colonToPeriod.toFixed(2)}x the ink of one period ` +
        `(minimum ${MIN_COLON_TO_PERIOD}): it paints faint`
    );
  }
  return { hyphenWidthRatio, touchingHyphens, colonToPeriod, failures };
}

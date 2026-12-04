/**
 * The glyph grade catches the row the user reported (#6380).
 *
 * `fixtures/issue-6380-windows-row.png` is one terminal row cropped from the
 * Windows screenshot in the issue (develop build, 100 % scaling, MesloLGS,
 * 8 px cells): `INFO:     127.0.0.1:50927 - "GET`. The analyser behind
 * terminalGlyphs.spec.ts must fail it for both symptoms, so a green glyph
 * grade means the symptoms are gone, not that the analyser cannot see them.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { gradeGlyphs, measureRow } from "./glyphGeometry";
import { decodePng } from "./glyphSample";

const ROW_TEXT = 'INFO:     127.0.0.1:50927 - "GET';
const CELL_WIDTH = 8;
const BACKGROUND: [number, number, number] = [18, 20, 25];

test("#6380: the glyph analyser fails the reported Windows row", async ({ page }) => {
  const png = readFileSync(join(import.meta.dirname, "fixtures", "issue-6380-windows-row.png"));
  const row = await decodePng(page, png);
  expect(row.width).toBe(ROW_TEXT.length * CELL_WIDTH);

  const cells = measureRow(row, ROW_TEXT, CELL_WIDTH, BACKGROUND);
  const hyphen = cells[ROW_TEXT.indexOf("-")];
  const colon = cells[ROW_TEXT.lastIndexOf(":")];
  const period = cells[ROW_TEXT.indexOf(".")];

  // The hyphen fills its whole 8 px cell.
  expect(hyphen.widthRatio).toBe(1);
  // The (white) colon's two dots carry less ink than one period.
  expect(colon.mass).toBeLessThan(period.mass);
  // A digit is neither: '1' keeps a blank column to each side.
  expect(cells[ROW_TEXT.indexOf("1")].touchesNeighbour).toBe(false);

  const verdict = gradeGlyphs(cells);
  expect(verdict.failures.join("\n")).toContain("reads as a dash");
  expect(verdict.failures.join("\n")).toContain("paints faint");
});

/**
 * `fixtures/issue-6380-windows-dejavu-row.png` is the WebGL row the Windows
 * CI leg painted with the fixed default face (DejaVuSansM, 8 px cells). Its
 * hyphens are 4 of 8 columns with a blank column each side, but the `x` of
 * `/x-y` overhangs one faint column into the hyphen's cell. That overhang is
 * the `x`'s ink, not the hyphen's: counted per cell, it read as a 63 % hyphen
 * touching its neighbour.
 */
test("#6380: a neighbour's overhang is not the hyphen's ink", async ({ page }) => {
  const sample = '2026-12-04 09:33:26 INFO: a-b-c 127.0.0.1:50927 - "GET /x-y HTTP/1.1"';
  const png = readFileSync(
    join(import.meta.dirname, "fixtures", "issue-6380-windows-dejavu-row.png")
  );
  const row = await decodePng(page, png);
  const cells = measureRow(row, sample, CELL_WIDTH, [15, 17, 23]);
  const hyphen = cells[sample.indexOf("x-y") + 1];
  expect(hyphen.widthRatio).toBe(0.5);
  expect(hyphen.touchesNeighbour).toBe(false);
  expect(gradeGlyphs(cells).failures).toEqual([]);
});
